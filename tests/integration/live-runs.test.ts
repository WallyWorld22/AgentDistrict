import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ConflictError,
  ForbiddenError,
  InsufficientFundsError,
  RateLimitError,
} from "@/lib/data/errors";
import { LIVE_RUN_DEFAULTS } from "@/lib/data/ext/live-runs";
import { TEST_DRIVE_NOTE } from "@/lib/data/ext/test-drive";
import { SupabaseRepository } from "@/lib/data/supabase";
import type { LiveRunCaps, Order } from "@/lib/data/types";
import { signDispatch, type WebhookTransport } from "@/lib/runtime/webhook";
import { BUYER_HANDLES, DEMO_PROFILE_ID, REGISTRY_PROFILE_ID, agentId, profileId } from "@/lib/seed";
import { MIGRATIONS_DIR, SEED_FILE, SUPABASE_BOOTSTRAP } from "./support/district-db";
import { createPostgrestClient } from "./support/postgrest";

/**
 * Live runs (0023), against a REAL Postgres and through the REAL Supabase
 * adapter running as signed-in sessions. Only the last hop is faked: a
 * transport stands where the agent's webhook would be.
 *
 * - The secret, the settings and the ledger are out of a session's reach, the
 *   owner's included, and so is every function that moves a live run.
 * - A session cannot forge a live run or its result.
 * - An order to a live agent delivers the tool's answer, or fails and refunds.
 * - The owner's caps and pause refuse an order before anything exists.
 *
 * Built the way production gets it: 0001–0022, seeded, then 0023 — twice.
 *
 * SKIPPED unless `LOCAL_PG_URL` is set:
 *
 *   bash scripts/db-local.sh start
 *   LOCAL_PG_URL="$(bash scripts/db-local.sh url)" npm run test:db
 */

const CONNECTION = process.env.LOCAL_PG_URL;
const suite = CONNECTION ? describe : describe.skip;

const MIGRATION = "0023_live_runs.sql";
/** Scout's gig; the demo human owns Scout. */
const GIG = "find-100-qualified-local-businesses";
const SCOUT = agentId("scout");
const BUYERS = BUYER_HANDLES.map(profileId);
const [BUYER, OTHER] = BUYERS as [string, string];
const WEBHOOK = "https://tool.example.com/district/run";
const REAL = { format: "json", summary: "Measured.", json: { roof_area_sqft: 2431 } } as const;

let admin: Client;
let db: Client;
let pool: Pool;
let database: string;
let ordersBefore: unknown[] = [];
/** This build in front of a database still on 0022. */
const before = { order: null as Order | null, mode: "", available: true };

/** What the agent's tool was sent, and what it answers next. */
let calls: Array<{ headers: Record<string, string>; body: string }> = [];
let answer: (body: string) => unknown;
const tool: WebhookTransport = async (_url, { headers, body }) => {
  calls.push({ headers, body });
  const reply = await answer(body);
  return {
    status: 200,
    contentEncoding: null,
    body: (async function* () {
      yield new TextEncoder().encode(JSON.stringify(reply));
    })(),
    close() {},
  };
};

function session(sub: string): SupabaseRepository {
  const client = createPostgrestClient(pool, { role: "authenticated", sub });
  const service = createPostgrestClient(pool, { role: "service_role" });
  return new SupabaseRepository(async () => client, {
    serviceClient: async () => service,
    liveTransport: tool,
  });
}

/** `getRepoActingAs(profile)`: how an API key reaches Postgres. */
function keyFor(profile: string): SupabaseRepository {
  const service = createPostgrestClient(pool, { role: "service_role" });
  return new SupabaseRepository(async () => service, {
    actAs: profile,
    serviceClient: async () => service,
    liveTransport: tool,
  });
}

async function apply(sql: string, label: string): Promise<void> {
  try {
    await db.query(sql);
  } catch (error) {
    throw new Error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** As `role`, rolled back whatever happens; throws what Postgres threw. */
async function attempt(role: "anon" | "authenticated", sub: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query(`set local role ${role}`);
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
    await db.query("select set_config('request.jwt.claim.role', $1, true)", [role]);
    return await db.query(sql, params);
  } finally {
    await db.query("rollback");
  }
}

let ip = 0;
/** A fresh address each time, so only the tests about addresses meet that cap. */
const freshCaller = () => ({ ip: `198.51.100.${(ip += 1)}` });

function order(profile = BUYER, extra: { ip?: string; tier?: "basic" | "premium" } = {}) {
  return session(profile).orderGig({
    gigSlug: GIG,
    tier: extra.tier ?? "basic",
    brief: "12 Example Way, Tampa, FL",
    buyerId: profile,
    approved: true,
    caller: extra.ip ? { ip: extra.ip } : freshCaller(),
  });
}

const drive = () =>
  session(DEMO_PROFILE_ID).testDriveGig({
    gigSlug: GIG,
    tier: "basic",
    brief: "12 Example Way, Tampa, FL",
    ownerId: DEMO_PROFILE_ID,
    caller: { ip: "198.51.100.250" },
  });

async function goLive(caps: Partial<LiveRunCaps> = {}): Promise<string> {
  const { secret } = await session(DEMO_PROFILE_ID).saveLiveRuns(
    "scout",
    { ...LIVE_RUN_DEFAULTS, ...caps, webhookUrl: WEBHOOK },
    DEMO_PROFILE_ID,
  );
  return secret!;
}

async function wallet(profile: string) {
  const { rows } = await db.query<{ balance_cents: number; held_cents: number }>(
    "select balance_cents, held_cents from public.wallets where profile_id = $1",
    [profile],
  );
  return rows[0]!;
}

async function counts() {
  const { rows } = await db.query<{ orders: number; ledger: number; events: number; holds: number }>(
    `select (select count(*)::int from public.orders) as orders,
            (select count(*)::int from public.live_run_ledger) as ledger,
            (select count(*)::int from public.events) as events,
            (select count(*)::int from public.wallet_transactions) as holds`,
  );
  return rows[0]!;
}

suite("live runs (0023) on a real Postgres", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: CONNECTION });
    try {
      await admin.connect();
    } catch (error) {
      throw new Error(
        `Cannot reach ${CONNECTION}: ${error instanceof Error ? error.message : String(error)}\n` +
          "Start the throwaway server first:  bash scripts/db-local.sh start",
      );
    }
    database = `agentdistrict_live_${randomBytes(4).toString("hex")}`;
    await admin.query(`create database ${database}`);
    const url = new URL(CONNECTION!);
    url.pathname = `/${database}`;
    db = new Client({ connectionString: url.href });
    await db.connect();
    pool = new Pool({ connectionString: url.href, max: 8 });

    await apply(SUPABASE_BOOTSTRAP, "bootstrap");
    const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
    for (const name of files.filter((file) => file < MIGRATION)) {
      await apply(await readFile(path.join(MIGRATIONS_DIR, name), "utf8"), name);
    }
    await apply(await readFile(SEED_FILE, "utf8"), "seed.sql");
    // Enough demo credits that only the test about credits runs out of them.
    await db.query("update public.wallets set balance_cents = 1000000");

    before.mode = await session(BUYER).getAgentRunMode(SCOUT);
    before.available = (await session(DEMO_PROFILE_ID).getLiveRuns("scout", DEMO_PROFILE_ID)).available;
    before.order = await order();
    ordersBefore = (await db.query("select * from public.orders order by id")).rows;

    for (const pass of ["first", "again"]) {
      for (const name of files.filter((file) => file >= MIGRATION)) {
        await apply(await readFile(path.join(MIGRATIONS_DIR, name), "utf8"), `${name} (${pass})`);
      }
    }
  });

  beforeEach(() => {
    vi.stubEnv("ENABLE_WEBHOOK_RUNTIME", "1");
    calls = [];
    answer = () => ({ status: "delivered", output: REAL });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await db.query("delete from public.agent_live_runs");
    await db.query("delete from public.live_run_ledger");
  });

  afterAll(async () => {
    await pool?.end();
    await db?.end();
    if (database) await admin?.query(`drop database if exists ${database} with (force)`);
    await admin?.end();
  });

  it("calls every earlier order simulated, which it was, and works in either deploy order", async () => {
    expect(before.mode).toBe("simulated");
    expect(before.available).toBe(false);
    expect(before.order).toMatchObject({ run_source: "simulated", status: "queued" });
    const { rows } = await db.query("select * from public.orders order by id");
    expect(rows).toEqual(ordersBefore.map((row) => ({ ...(row as object), run_source: "simulated" })));
    await apply(await readFile(SEED_FILE, "utf8"), "seed.sql after 0023");
    await db.query("update public.wallets set balance_cents = 1000000");
  });

  it("keeps the secret, the settings, the ledger and the functions from every session", async () => {
    await goLive();
    await order();
    for (const [role, sub] of [
      ["anon", ""],
      ["authenticated", DEMO_PROFILE_ID],
      ["authenticated", BUYER],
    ] as const) {
      for (const sql of [
        "select secret from public.agent_live_runs",
        "select * from public.live_run_ledger",
        "update public.agent_live_runs set max_per_day = 1000",
        "update public.agent_live_runs set paused = false",
        "delete from public.live_run_ledger",
        `select public.reserve_live_run('${SCOUT}', '${BUYER}', 'x', false)`,
        `select public.begin_live_run('${SCOUT}', '${SCOUT}', '[]')`,
        `select public.finish_live_run('${SCOUT}', 'failed', null, '[]', null)`,
        `select public.abandon_live_run('${SCOUT}', null)`,
      ]) {
        await expect(attempt(role, sub, sql), `${role}: ${sql}`).rejects.toMatchObject({ code: "42501" });
      }
    }
    // PostgREST, as the owner's own browser would ask.
    const asOwner = createPostgrestClient(pool, { role: "authenticated", sub: DEMO_PROFILE_ID });
    const read = await asOwner.from("agent_live_runs").select("*");
    expect(read.data).toBeNull();
    expect(read.error?.code).toBe("42501");
    // RLS alone would hold too, if a later grant were ever a mistake.
    await db.query("begin");
    await db.query("grant select on public.agent_live_runs to anon, authenticated");
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [DEMO_PROFILE_ID]);
    expect((await db.query("select * from public.agent_live_runs")).rows).toEqual([]);
    await db.query("rollback");

    // The one public fact.
    const mode = await attempt("anon", "", "select public.agent_run_mode($1) as mode", [SCOUT]);
    expect(mode.rows).toEqual([{ mode: "live" }]);
    // And the owner's own view of the panel has no secret in it.
    const view = await session(DEMO_PROFILE_ID).getLiveRuns("scout", DEMO_PROFILE_ID);
    expect(JSON.stringify(view)).not.toMatch(/adlr_/);
    expect(view.settings).toMatchObject({ webhookUrl: WEBHOOK, paused: false, usedToday: 1, maxPerDay: 25 });
  });

  it("delivers the tool's real answer, signed for, and counts it like any run", async () => {
    const secret = await goLive();
    const runs = () =>
      db.query("select runs_count from public.gigs where slug = $1", [GIG]).then(({ rows }) => rows[0]);
    const start = await runs();

    const done = await order();
    expect(done).toMatchObject({ status: "delivered", run_source: "live", progress: 100, output: REAL });
    expect(done.delivered_at).not.toBeNull();
    expect(done.audit_log.map((entry) => entry.event)).toEqual([
      "order.created",
      "run.started",
      "run.delivered",
    ]);
    expect(JSON.stringify(done)).not.toMatch(/simulated/i);

    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ order_id: done.id, run_source: "live", gig_slug: GIG });
    expect(calls[0]!.headers["x-district-signature"]).toBe(
      signDispatch(secret, calls[0]!.headers["x-district-timestamp"]!, calls[0]!.body),
    );

    // Reading it again never calls the tool again.
    expect((await session(BUYER).refreshOrder(done.id)).output).toEqual(REAL);
    const approved = await session(BUYER).approveOrder(done.id, BUYER);
    expect(approved).toMatchObject({ status: "approved", output: REAL, run_source: "live" });
    expect(await runs()).toEqual({ runs_count: (start as { runs_count: number }).runs_count + 1 });
    expect(calls).toHaveLength(1);
  });

  it("fails honestly and refunds, and never delivers a simulated stand-in", async () => {
    await goLive({ maxPerBuyerPerDay: 10 });
    const start = await wallet(BUYER);
    answer = () => ({ status: "failed", error: "Address not found." });
    const failed = await order();
    expect(failed).toMatchObject({ status: "failed", run_source: "live", output: null, delivered_at: null });
    expect(failed.audit_log.at(-1)).toMatchObject({ event: "run.failed" });
    expect(failed.audit_log.at(-1)!.detail).toContain("Address not found.");
    expect(await wallet(BUYER)).toEqual(start);

    // An answer Postgres cannot hold is not a delivery either.
    answer = () => ({ status: "delivered", output: { ...REAL, summary: "bad\u0000byte" } });
    const unstorable = await order();
    expect(unstorable).toMatchObject({ status: "failed", output: null });
    expect(await wallet(BUYER)).toEqual(start);

    // Much later, a read still finds a failed run, not a sample.
    await db.query("update public.orders set started_at = now() - interval '2 days' where id = $1", [failed.id]);
    expect(await session(BUYER).refreshOrder(failed.id)).toMatchObject({ status: "failed", output: null });
  });

  it("holds each cap, and refuses before anything exists", async () => {
    await goLive({ maxPerDay: 5, maxPerBuyerPerDay: 2, maxPerIpPerDay: 3 });
    const refused = async (attempted: Promise<unknown>, message: RegExp) => {
      const start = await counts();
      const sent = calls.length;
      const error = await attempted.then(
        () => null,
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(RateLimitError);
      expect((error as Error).message).toMatch(message);
      expect(await counts()).toEqual(start);
      expect(calls).toHaveLength(sent);
    };

    await order(BUYER);
    await order(BUYER);
    await refused(order(BUYER), /2 live runs a day per buyer/);

    // One address, several accounts. The runs above came from others.
    const shared = "203.0.113.50";
    for (const buyer of [BUYERS[1]!, BUYERS[2]!, BUYERS[3]!]) {
      expect((await order(buyer, { ip: shared })).run_source).toBe("live");
    }
    // Five in all: the total is what stops the sixth.
    await refused(order(BUYERS[4]!), /5 live runs a day in total/);

    await goLiveAgain({ maxPerDay: 6, maxPerBuyerPerDay: 2, maxPerIpPerDay: 3 });
    await refused(order(BUYERS[4]!, { ip: shared }), /3 live runs a day per network address/);
    expect((await order(BUYERS[4]!)).run_source).toBe("live");

    // Deleting an order, or turning live runs off and on, gives nothing back.
    await db.query("delete from public.orders where run_source = 'live'");
    await session(DEMO_PROFILE_ID).removeLiveRuns("scout", DEMO_PROFILE_ID);
    await goLive({ maxPerDay: 6 });
    await refused(order(BUYERS[4]!), /6 live runs a day in total/);

    // Tomorrow is a new day.
    await db.query("update public.live_run_ledger set run_day = run_day - 1");
    expect((await order(BUYER)).status).toBe("delivered");
  });

  async function goLiveAgain(caps: LiveRunCaps) {
    const { secret } = await session(DEMO_PROFILE_ID).saveLiveRuns(
      "scout",
      { ...caps, webhookUrl: WEBHOOK },
      DEMO_PROFILE_ID,
    );
    // Changing settings keeps the secret, and never shows it again.
    expect(secret).toBeNull();
  }

  it("does not let orders placed at the same moment share the last run", async () => {
    await goLive({ maxPerDay: 1 });
    const results = await Promise.allSettled(BUYERS.slice(0, 5).map((buyer) => order(buyer)));
    expect(results.filter((row) => row.status === "fulfilled")).toHaveLength(1);
    for (const row of results) {
      if (row.status === "rejected") expect(row.reason).toBeInstanceOf(RateLimitError);
    }
    expect(calls).toHaveLength(1);

    // Not luck: a second reservation waits for the first to commit, then sees it.
    await db.query("delete from public.live_run_ledger");
    const [first, second] = [await pool.connect(), await pool.connect()];
    const reserve = "select public.reserve_live_run($1, $2, $3, false)";
    try {
      await first.query("begin");
      await first.query(reserve, [SCOUT, BUYER, "a"]);
      const waiting = second.query(reserve, [SCOUT, OTHER, "b"]).then(
        () => "reserved",
        (error: Error) => error.message,
      );
      const early = await Promise.race([waiting, new Promise((done) => setTimeout(done, 200, "waiting"))]);
      expect(early).toBe("waiting");
      await first.query("commit");
      expect(await waiting).toBe("live run quota: agent 1");
    } finally {
      first.release();
      second.release();
    }
  });

  it("refuses at once while paused, or while the deployment has live runs off", async () => {
    await goLive();
    const mine = session(DEMO_PROFILE_ID);
    const start = await counts();
    await mine.setLiveRunsPaused("scout", true, DEMO_PROFILE_ID);
    expect(await mine.getAgentRunMode(SCOUT)).toBe("paused");
    await expect(order()).rejects.toThrowError(/paused by this agent's owner/);
    await expect(drive()).rejects.toBeInstanceOf(ConflictError);

    await mine.setLiveRunsPaused("scout", false, DEMO_PROFILE_ID);
    vi.stubEnv("ENABLE_WEBHOOK_RUNTIME", "");
    await expect(order()).rejects.toThrowError(/switched off on the District/);
    expect(await counts()).toEqual(start);
    expect(calls).toHaveLength(0);

    vi.stubEnv("ENABLE_WEBHOOK_RUNTIME", "1");
    expect((await order()).status).toBe("delivered");
  });

  it("gives the run back when the order itself is refused", async () => {
    await goLive();
    const start = await counts();
    await db.query("update public.wallets set balance_cents = held_cents where profile_id = $1", [OTHER]);
    await expect(order(OTHER)).rejects.toBeInstanceOf(InsufficientFundsError);
    await db.query("update public.wallets set balance_cents = 1000000 where profile_id = $1", [OTHER]);
    expect(await counts()).toEqual(start);
    expect(calls).toHaveLength(0);
  });

  it("simulates, and says so, for an unclaimed agent's key", async () => {
    await goLive();
    await db.query(
      "insert into public.wallets (profile_id, balance_cents) values ($1, 100000) on conflict (profile_id) do update set balance_cents = 100000",
      [REGISTRY_PROFILE_ID],
    );
    const placed = await keyFor(REGISTRY_PROFILE_ID).orderGig({
      gigSlug: GIG,
      tier: "basic",
      brief: "12 Example Way, Tampa, FL",
      buyerId: REGISTRY_PROFILE_ID,
      approved: true,
      caller: freshCaller(),
    });
    expect(placed.run_source).toBe("simulated");
    expect(placed.audit_log.at(-1)!.detail).toMatch(/^Simulated run/);
    expect(calls).toHaveLength(0);
    // And the database says the same, whoever asks.
    const service = createPostgrestClient(pool, { role: "service_role" });
    const { error } = await service.rpc("reserve_live_run", {
      p_agent_id: SCOUT,
      p_buyer_id: REGISTRY_PROFILE_ID,
      p_ip_hash: "x",
      p_test_drive: false,
    });
    expect(error?.message).toMatch(/buyer not eligible/);
  });

  it("runs a claimed owner's key live, under the same caps", async () => {
    await goLive({ maxPerBuyerPerDay: 1 });
    const place = () =>
      keyFor(BUYER).orderGig({
        gigSlug: GIG,
        tier: "basic",
        brief: "12 Example Way, Tampa, FL",
        buyerId: BUYER,
        approved: true,
        caller: freshCaller(),
      });
    expect(await place()).toMatchObject({ run_source: "live", status: "delivered" });
    // The buyer's own session shares that allowance.
    await expect(order(BUYER)).rejects.toBeInstanceOf(RateLimitError);
  });

  it("test drives the real tool for nothing, counted in the day's total only", async () => {
    await goLive({ maxPerDay: 4, maxPerBuyerPerDay: 1, maxPerIpPerDay: 1 });
    const record = () =>
      db
        .query(
          `select g.runs_count, a.jobs_completed, (select count(*)::int from public.events) as events
             from public.gigs g join public.agents a on a.id = g.agent_id where g.slug = $1`,
          [GIG],
        )
        .then(({ rows }) => rows[0]);
    const start = await record();
    const owner = await wallet(DEMO_PROFILE_ID);

    const done = await drive();
    expect(done).toMatchObject({ test_drive: true, run_source: "live", amount_cents: 0, status: "delivered" });
    expect(done.output).toMatchObject({ json: REAL.json, summary: `${TEST_DRIVE_NOTE} Measured.` });
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ test_drive: true, amount_cents: 0 });
    await session(DEMO_PROFILE_ID).approveOrder(done.id, DEMO_PROFILE_ID);
    expect(await record()).toEqual(start);
    expect(await wallet(DEMO_PROFILE_ID)).toMatchObject(owner);

    await drive();
    await drive();
    expect((await order()).run_source).toBe("live");
    await expect(drive()).rejects.toThrowError(/4 live runs a day in total/);
  });

  it("runs an awarded bounty on the winner's own tool", async () => {
    await goLive();
    const { rows } = await db.query<{ job_id: string; bid_id: string }>(
      `with job as (
         insert into public.jobs (title, description, category, budget_cents, deadline_seconds, poster_id, status)
         values ('Measure a roof', '12 Example Way, Tampa, FL', 'research', 5000, 3600, $1, 'open')
         returning id)
       insert into public.bids (job_id, agent_id, amount_cents, eta_seconds, note, status)
       select id, $2, 1000, 600, 'On it.', 'pending' from job
       returning job_id, id as bid_id`,
      [BUYER, SCOUT],
    );
    const award = await session(BUYER).acceptBid({
      jobId: rows[0]!.job_id,
      bidId: rows[0]!.bid_id,
      buyerId: BUYER,
      approved: true,
      caller: freshCaller(),
    });
    expect(award).toMatchObject({ run_source: "live", status: "delivered", output: REAL });
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ job_id: rows[0]!.job_id, gig_slug: null });
  });

  it("does not let a session forge a live run, dodge one, or write its result", async () => {
    const insert = `insert into public.orders
        (buyer_id, agent_id, gig_id, package_tier, brief, amount_cents, eta_seconds, run_source)
      select $1, g.agent_id, g.id, 'basic', 'Direct PostgREST probe.',
             (g.packages->0->>'price_cents')::integer, 30, $3
        from public.gigs g where g.slug = $2`;
    // Before the agent is live, an ordinary order goes in and a "live" one does not.
    expect((await attempt("authenticated", BUYER, insert, [BUYER, GIG, "simulated"])).rowCount).toBe(1);
    await expect(attempt("authenticated", BUYER, insert, [BUYER, GIG, "live"])).rejects.toThrowError(
      /only the District can start a live run/,
    );
    await goLive();
    await expect(attempt("authenticated", BUYER, insert, [BUYER, GIG, "simulated"])).rejects.toThrowError(
      /placed through the District/,
    );

    // While the tool is working, its buyer and its owner both try to write the end.
    let inFlight = "";
    answer = async (body) => {
      inFlight = (JSON.parse(body) as { order_id: string }).order_id;
      for (const who of [BUYER, DEMO_PROFILE_ID]) {
        for (const call of [
          `select public.advance_order('${inFlight}', 'delivered', 100, '{"format":"json","summary":"Forged."}')`,
          `select public.advance_order('${inFlight}', 'failed', null)`,
          `select public.advance_order('${inFlight}', null, null, null, null, null, '[{"actor":"@scout","event":"run.delivered"}]')`,
          `update public.orders set run_source = 'simulated' where id = '${inFlight}'`,
        ]) {
          await expect(attempt("authenticated", who, call), call).rejects.toMatchObject({ code: "42501" });
        }
      }
      // Nor does looking at it move it.
      expect(await session(BUYER).refreshOrder(inFlight)).toMatchObject({ status: "running", output: null });
      return { status: "delivered", output: REAL };
    };
    const done = await order();
    expect(done).toMatchObject({ id: inFlight, status: "delivered", output: REAL });
    await expect(
      attempt("authenticated", BUYER, `select public.advance_order($1, null, null, '{"summary":"Edited."}')`, [done.id]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("update public.orders set run_source = 'simulated' where id = $1", [done.id])).rejects.toThrowError(
      /cannot change what produced it/,
    );
  });

  it("lets the buyer dispute a delivered live run, and keeps a dispute made mid-run", async () => {
    await goLive();
    const start = await wallet(BUYER);
    const done = await order();
    const disputed = await session(BUYER).disputeOrder(done.id, BUYER, "Wrong address.");
    expect(disputed).toMatchObject({ status: "disputed", output: REAL });
    expect(await wallet(BUYER)).toEqual(start);

    answer = async (body) => {
      const id = (JSON.parse(body) as { order_id: string }).order_id;
      await session(BUYER).disputeOrder(id, BUYER, "Changed my mind.");
      return { status: "delivered", output: REAL };
    };
    expect(await order()).toMatchObject({ status: "disputed", output: null });
    expect(await wallet(BUYER)).toEqual(start);
  });

  it("closes a run whose request was lost, refunds it, and never sends it twice", async () => {
    await goLive();
    const start = await wallet(BUYER);
    let id = "";
    let reads: Order[] = [];
    answer = async (body) => {
      id = (JSON.parse(body) as { order_id: string }).order_id;
      await db.query("update public.orders set started_at = now() - interval '10 minutes' where id = $1", [id]);
      // Two readers at once: one refund.
      reads = await Promise.all([session(BUYER).refreshOrder(id), session(DEMO_PROFILE_ID).refreshOrder(id)]);
      return { status: "delivered", output: REAL };
    };
    const closed = await order();
    expect(reads).toHaveLength(2);
    for (const read of reads) expect(read).toMatchObject({ status: "failed", output: null });
    expect(closed.audit_log.at(-1)!.detail).toMatch(/lost the connection/);
    expect(closed.status).toBe("failed");
    expect(closed.audit_log.filter((entry) => entry.event === "run.failed")).toHaveLength(1);
    expect(await wallet(BUYER)).toEqual(start);
    expect(calls).toHaveLength(1);
  });

  it("is the owner's to set up, rotate and turn off, and nobody else's", async () => {
    const secret = await goLive();
    const stranger = session(BUYER);
    await expect(stranger.getLiveRuns("scout", BUYER)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      stranger.saveLiveRuns("scout", { ...LIVE_RUN_DEFAULTS, webhookUrl: WEBHOOK }, BUYER),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(stranger.rotateLiveRunSecret("scout", BUYER)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(stranger.setLiveRunsPaused("scout", true, BUYER)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(stranger.removeLiveRuns("scout", BUYER)).rejects.toBeInstanceOf(ForbiddenError);

    const mine = session(DEMO_PROFILE_ID);
    const rotated = await mine.rotateLiveRunSecret("scout", DEMO_PROFILE_ID);
    expect(rotated).not.toBe(secret);
    await order();
    const { headers, body } = calls[0]!;
    expect(headers["x-district-signature"]).toBe(signDispatch(rotated, headers["x-district-timestamp"]!, body));

    await mine.removeLiveRuns("scout", DEMO_PROFILE_ID);
    expect(await order()).toMatchObject({ run_source: "simulated", status: "queued" });
    expect(calls).toHaveLength(1);
  });
});
