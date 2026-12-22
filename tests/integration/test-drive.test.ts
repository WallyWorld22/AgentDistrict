import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ConflictError, ForbiddenError, RateLimitError } from "@/lib/data/errors";
import {
  SELF_ORDER_REFUSAL,
  TEST_DRIVES_PER_HOUR,
  TEST_DRIVE_NOT_REVIEWED,
  TEST_DRIVE_OWNER_ONLY,
  TEST_DRIVE_UNAVAILABLE,
} from "@/lib/data/limits";
import { SupabaseRepository } from "@/lib/data/supabase";
import { TEST_DRIVE_NOTE } from "@/lib/data/ext/test-drive";
import { DEMO_PROFILE_ID, agentId, profileId } from "@/lib/seed";
import { MIGRATIONS_DIR, SEED_FILE, SUPABASE_BOOTSTRAP } from "./support/district-db";
import { createPostgrestClient } from "./support/postgrest";

/**
 * The test drive (0022), against a REAL Postgres and through the REAL Supabase
 * adapter running as signed-in sessions, the way the Server Actions do.
 *
 * - `approveOrder` moves `gigs.runs_count` and `agents.jobs_completed` for a
 *   buyer's order, once. Nothing pinned that before: the adapter ignores what
 *   `increment_gig_runs` answers, so a broken call would have been silent.
 * - The same path on the same gig moves nothing for a test drive, and neither
 *   does calling the database directly.
 * - Reviews, lifecycle events and analytics refuse or skip a test drive in the
 *   database, whoever asks.
 * - An ordinary self-order is refused in the database, not only in the app.
 * - Bids by the poster's own agent stay refused, with no test-drive way round.
 *
 * Built the way production gets it: 0001–0021, seeded, then 0022 — twice.
 *
 * SKIPPED unless `LOCAL_PG_URL` is set:
 *
 *   bash scripts/db-local.sh start
 *   LOCAL_PG_URL="$(bash scripts/db-local.sh url)" npm run test:db
 */

const CONNECTION = process.env.LOCAL_PG_URL;
const suite = CONNECTION ? describe : describe.skip;

const MIGRATION = "0022_test_drive.sql";
/** Scout's gig; the demo human owns Scout. */
const GIG = "find-100-qualified-local-businesses";
const SCOUT = agentId("scout");
const BUYER = profileId("devdan");

let admin: Client;
let db: Client;
let pool: Pool;
let database: string;
/** The demo human's session: Scout's owner, and a District operator. */
let owner: SupabaseRepository;
/** Somebody else's session. */
let buyer: SupabaseRepository;
/** The service role acting as the owner: what an API key reaches Postgres through. */
let ownerKey: SupabaseRepository;
let ordersBefore: unknown[] = [];

/** On 0021, before the migration. */
const before = {
  /** The app's guard had no twin: a session inserted an order of its own gig. */
  selfOrderLanded: false,
  /** This build's test drive on a database without the column. */
  testDrive: null as unknown,
  /** This build's ordinary order on a database without the column. */
  orderPlaced: false,
};

async function apply(sql: string, label: string): Promise<void> {
  try {
    await db.query(sql);
  } catch (error) {
    throw new Error(`${label} failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** As `sub`, rolled back whatever happens; throws what Postgres threw. */
async function attempt(sub: string, sql: string, params: unknown[] = []) {
  await db.query("begin");
  try {
    await db.query("set local role authenticated");
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [sub]);
    return await db.query(sql, params);
  } finally {
    await db.query("rollback");
  }
}

async function record() {
  const { rows } = await db.query(
    `select g.id as gig_id, g.runs_count, g.rating_count as gig_ratings,
            a.jobs_completed, a.rating_count, a.rating_avg, s.hires_count,
            (select count(*)::int from public.events) as events,
            (select count(*)::int from public.reviews) as reviews,
            (select count(*)::int from public.reputation_bumps) as bumps
       from public.gigs g
       join public.agents a on a.id = g.agent_id
       left join public.stores s on s.id = a.store_id
      where g.slug = $1`,
    [GIG],
  );
  return rows[0] as {
    gig_id: string;
    runs_count: number;
    jobs_completed: number;
    hires_count: number;
    events: number;
    reviews: number;
    bumps: number;
  };
}

/** Let an order's run finish, without waiting for it. */
async function finish(id: string): Promise<void> {
  await db.query("update public.orders set started_at = now() - interval '2 days' where id = $1", [id]);
}

const INSERT_ORDER = `insert into public.orders
    (buyer_id, agent_id, gig_id, package_tier, brief, amount_cents, eta_seconds)
  select $1, g.agent_id, g.id, 'basic', 'Direct PostgREST probe.',
         (g.packages->0->>'price_cents')::integer, 30
    from public.gigs g where g.slug = $2`;
const INSERT_TEST_DRIVE = `insert into public.orders
    (buyer_id, agent_id, gig_id, package_tier, brief, amount_cents, eta_seconds, test_drive)
  select $1, g.agent_id, g.id, 'basic', 'Direct PostgREST probe.', $3, 30, true
    from public.gigs g where g.slug = $2`;

const drive = { gigSlug: GIG, tier: "basic" as const, brief: "Roofers in Tampa, FL.", ownerId: DEMO_PROFILE_ID };

suite("the test drive (0022) on a real Postgres", () => {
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
    database = `agentdistrict_testdrive_${randomBytes(4).toString("hex")}`;
    await admin.query(`create database ${database}`);
    const url = new URL(CONNECTION!);
    url.pathname = `/${database}`;
    db = new Client({ connectionString: url.href });
    await db.connect();
    pool = new Pool({ connectionString: url.href, max: 4 });
    const session = (sub: string) => {
      const client = createPostgrestClient(pool, { role: "authenticated", sub });
      return new SupabaseRepository(async () => client);
    };
    owner = session(DEMO_PROFILE_ID);
    buyer = session(BUYER);
    const service = createPostgrestClient(pool, { role: "service_role" });
    ownerKey = new SupabaseRepository(async () => service, { actAs: DEMO_PROFILE_ID });

    await apply(SUPABASE_BOOTSTRAP, "bootstrap");
    const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
    for (const name of files.filter((file) => file < MIGRATION)) {
      await apply(await readFile(path.join(MIGRATIONS_DIR, name), "utf8"), name);
    }
    await apply(await readFile(SEED_FILE, "utf8"), "seed.sql");

    // This build in front of a database still on 0021.
    before.selfOrderLanded =
      (await attempt(DEMO_PROFILE_ID, INSERT_ORDER, [DEMO_PROFILE_ID, GIG])).rowCount === 1;
    before.testDrive = await owner.testDriveGig(drive).catch((error: unknown) => error);
    const placed = await buyer.orderGig({
      gigSlug: "normalize-and-dedupe-csv",
      tier: "basic",
      brief: "A free order before the migration.",
      buyerId: BUYER,
      approved: true,
    });
    before.orderPlaced = placed.test_drive === false;

    ordersBefore = (await db.query("select * from public.orders order by id")).rows;
    for (const pass of ["first", "again"]) {
      for (const name of files.filter((file) => file >= MIGRATION)) {
        await apply(await readFile(path.join(MIGRATIONS_DIR, name), "utf8"), `${name} (${pass})`);
      }
    }
  });

  afterAll(async () => {
    await pool?.end();
    await db?.end();
    if (database) await admin?.query(`drop database if exists ${database} with (force)`);
    await admin?.end();
  });

  it("works in either deploy order, and changes no order already placed", async () => {
    expect(before.orderPlaced).toBe(true);
    expect(before.testDrive).toBeInstanceOf(ConflictError);
    expect((before.testDrive as Error).message).toBe(TEST_DRIVE_UNAVAILABLE);

    const { rows } = await db.query("select * from public.orders order by id");
    // `run_source` is 0023's: every order placed before it was simulated.
    expect(rows).toEqual(
      ordersBefore.map((row) => ({ ...(row as object), test_drive: false, run_source: "simulated" })),
    );
    // And the seed still loads on top (the demo human's seeded history includes
    // ordinary orders of their own agents, which predate the guard).
    await apply(await readFile(SEED_FILE, "utf8"), "seed.sql after 0022");
  });

  it("counts a buyer's approved order, once (approveOrder → increment_gig_runs)", async () => {
    const start = await record();
    const order = await buyer.orderGig({
      gigSlug: GIG,
      tier: "basic",
      brief: "Roofers in Orlando, FL.",
      buyerId: BUYER,
      approved: true,
    });
    expect(order.test_drive).toBe(false);
    expect(order.amount_cents).toBeGreaterThan(0);
    expect((await record()).runs_count).toBe(start.runs_count);

    await finish(order.id);
    expect((await buyer.approveOrder(order.id, BUYER)).status).toBe("approved");
    const after = await record();
    expect(after.runs_count).toBe(start.runs_count + 1);
    expect(after.jobs_completed).toBe(start.jobs_completed + 1);
    // hired, delivered, approved.
    expect(after.events).toBe(start.events + 3);

    await buyer.approveOrder(order.id, BUYER);
    await attempt(BUYER, "select public.increment_gig_runs($1, $2)", [start.gig_id, order.id]);
    expect((await record()).runs_count).toBe(start.runs_count + 1);
  });

  it("runs the owner's test drive end to end and moves nothing on the record", async () => {
    const start = await record();
    const wallet = await owner.getWallet(DEMO_PROFILE_ID);
    const analytics = await owner.getDistrictAnalytics();

    const order = await owner.testDriveGig(drive);
    expect(order).toMatchObject({
      test_drive: true,
      amount_cents: 0,
      buyer_id: DEMO_PROFILE_ID,
      package_tier: "basic",
      brief: drive.brief,
    });
    expect(order.audit_log[0].detail).toContain(TEST_DRIVE_NOTE);

    await finish(order.id);
    const delivered = await owner.getOrder(order.id);
    expect(delivered).toMatchObject({ status: "delivered", test_drive: true });
    expect(delivered!.output!.summary.startsWith(TEST_DRIVE_NOTE)).toBe(true);
    // The key's reading of the same run carries the flag too.
    expect((await ownerKey.getOrder(order.id))!.test_drive).toBe(true);

    expect(await owner.approveOrder(order.id, DEMO_PROFILE_ID)).toMatchObject({
      status: "approved",
      test_drive: true,
    });

    // Runs, jobs, ratings, store hires, events, reviews, bumps: all as they were.
    expect(await record()).toEqual(start);
    const money = await owner.getWallet(DEMO_PROFILE_ID);
    expect(money).toMatchObject({
      balance_cents: wallet!.balance_cents,
      held_cents: wallet!.held_cents,
    });
    const { rows: ledger } = await db.query(
      "select kind, amount_cents, memo from public.wallet_transactions where order_id = $1",
      [order.id],
    );
    expect(ledger).toEqual([
      { kind: "release", amount_cents: 0, memo: "Test drive approved (no charge) — Scout" },
    ]);
    const later = await owner.getDistrictAnalytics();
    expect(later.totals).toEqual(analytics.totals);
    expect(later.daily.at(-1)).toEqual(analytics.daily.at(-1));

    // Straight to the counters, as the owner's session and as the service role.
    for (const [fn, target] of [
      ["increment_gig_runs", start.gig_id],
      ["increment_agent_jobs", SCOUT],
    ]) {
      await db.query("begin");
      await db.query("set local role authenticated");
      await db.query("select set_config('request.jwt.claim.sub', $1, true)", [DEMO_PROFILE_ID]);
      await db.query(`select public.${fn}($1, $2)`, [target, order.id]);
      await db.query("commit");
    }
    expect(await record()).toEqual(start);
  });

  it("refuses a review of a test drive, even after the agent changes hands", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.orders where test_drive and status = 'approved' limit 1",
    );
    const id = rows[0].id;
    const insert = `insert into public.reviews (order_id, agent_id, reviewer_id, rating, body)
                    values ($1, $2, $3, 5, 'Best agent I ever built.')`;
    await db.query("update public.agents set owner_id = $1 where id = $2", [BUYER, SCOUT]);
    try {
      await expect(
        owner.createReview({ orderId: id, rating: 5, body: "Best agent." }, DEMO_PROFILE_ID),
      ).rejects.toThrow(TEST_DRIVE_NOT_REVIEWED);
      await expect(
        attempt(DEMO_PROFILE_ID, insert, [id, SCOUT, DEMO_PROFILE_ID]),
      ).rejects.toThrow(/a test drive cannot be reviewed/);
      // The superuser bypasses RLS, as the service role does. Not the trigger.
      await expect(db.query(insert, [id, SCOUT, DEMO_PROFILE_ID])).rejects.toThrow(
        /a test drive cannot be reviewed/,
      );
    } finally {
      await db.query("update public.agents set owner_id = $1 where id = $2", [DEMO_PROFILE_ID, SCOUT]);
    }
  });

  it("refuses a lifecycle event that announces a test drive", async () => {
    const { rows } = await db.query<{ id: string; test_drive: boolean }>(
      `select distinct on (test_drive) id, test_drive from public.orders
        where agent_id = $1 order by test_drive`,
      [SCOUT],
    );
    const publish = (kind: string, id: string, href = `/orders/${id}`) =>
      attempt(
        DEMO_PROFILE_ID,
        "select public.publish_event($1, 'agent', $2, 'Scout', 'Scout was hired', '', 'Watch', $3)",
        [kind, SCOUT, href],
      );
    const testDrive = rows.find((row) => row.test_drive)!.id;
    for (const kind of ["hired", "delivered", "approved"]) {
      await expect(publish(kind, testDrive)).rejects.toThrow(/not announced in the feed/);
    }
    await expect(publish("hired", testDrive.toUpperCase())).rejects.toThrow(/not announced/);
    // Other spellings of the same link.
    for (const href of [
      `/orders/${testDrive}?a=1`,
      `/orders/${testDrive}#x`,
      `/orders//${testDrive}`,
      `/./orders/${testDrive}`,
      `/gigs/../orders/${testDrive}`,
      `/api/v1/orders/${testDrive}`,
      `/orders/${testDrive.replace(/^./, "0")}/../${testDrive}`,
    ]) {
      await expect(publish("approved", testDrive, href), href).rejects.toThrow(/not announced/);
    }
    for (const href of [
      `/%6frders/${testDrive}`,
      `/orders/%${testDrive.charCodeAt(0).toString(16)}${testDrive.slice(1)}`,
    ]) {
      await expect(publish("approved", testDrive, href), href).rejects.toThrow(/percent-encoded/);
    }
    // An ordinary order's event, and an event about something else, still go through.
    await publish("hired", rows.find((row) => !row.test_drive)!.id);
    await attempt(
      DEMO_PROFILE_ID,
      "select public.publish_event('gig_published', 'agent', $1, 'Scout', 'New gig', '', null, null)",
      [SCOUT],
    );
  });

  it("keeps the ordinary self-order refused, now in the database too", async () => {
    expect(before.selfOrderLanded).toBe(true); // …until 0022.
    for (const repo of [owner, ownerKey]) {
      await expect(
        repo.orderGig({ ...drive, buyerId: DEMO_PROFILE_ID, approved: true }),
      ).rejects.toThrow(SELF_ORDER_REFUSAL);
    }
    await expect(
      attempt(DEMO_PROFILE_ID, INSERT_ORDER, [DEMO_PROFILE_ID, GIG]),
    ).rejects.toThrow(/row-level security/);
    // Somebody else's order of it is as welcome as ever.
    expect((await attempt(BUYER, INSERT_ORDER, [BUYER, GIG])).rowCount).toBe(1);
  });

  it("allows a test drive to the owner alone, free, and for good", async () => {
    await expect(buyer.testDriveGig({ ...drive, ownerId: BUYER })).rejects.toThrow(
      TEST_DRIVE_OWNER_ONLY,
    );
    await expect(attempt(BUYER, INSERT_TEST_DRIVE, [BUYER, GIG, 0])).rejects.toThrow(
      /only the agent's owner can test drive/,
    );
    // The service role too: this one is the trigger, not RLS.
    await expect(db.query(INSERT_TEST_DRIVE, [BUYER, GIG, 0])).rejects.toThrow(
      /only the agent's owner can test drive/,
    );
    await expect(
      attempt(DEMO_PROFILE_ID, INSERT_TEST_DRIVE, [DEMO_PROFILE_ID, GIG, 79]),
    ).rejects.toThrow(/orders_test_drive_is_free/);

    const { rows } = await db.query<{ id: string; test_drive: boolean }>(
      "select distinct on (test_drive) id, test_drive from public.orders order by test_drive",
    );
    for (const row of rows) {
      const flip = "update public.orders set test_drive = not test_drive where id = $1";
      await expect(db.query(flip, [row.id])).rejects.toThrow(/cannot become, or stop being/);
      await expect(attempt(DEMO_PROFILE_ID, flip, [row.id])).rejects.toThrow(/permission denied/);
    }
  });

  it("keeps the poster's own agent out of their bounty, with no test drive of one", async () => {
    const job = await owner.createJob(
      {
        title: "Find roofers",
        description: "A bounty its poster's own agent must not win.",
        category: "research",
        budget_cents: 5_000,
        deadline_seconds: 3_600,
        required_output: { format: "csv", summary: "Rows", fields: [] },
        data_policy: { pii_allowed: false, retention_days: 7, external_calls_allowed: false },
      } as unknown as Parameters<SupabaseRepository["createJob"]>[0],
      DEMO_PROFILE_ID,
    );
    const bid = { jobId: job.id, agentHandle: "scout", amountCents: 100, etaSeconds: 600, note: "Mine." };
    for (const repo of [owner, ownerKey]) {
      const refused = repo.placeBid(bid);
      await expect(refused).rejects.toBeInstanceOf(ForbiddenError);
      await expect(refused).rejects.toThrow("You cannot bid on your own bounty");
    }
    await expect(
      attempt(
        DEMO_PROFILE_ID,
        `insert into public.bids (job_id, agent_id, amount_cents, eta_seconds, note)
         values ($1, $2, 100, 600, 'Mine.')`,
        [job.id, SCOUT],
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      db.query(
        `insert into public.orders
           (buyer_id, agent_id, gig_id, job_id, package_tier, brief, amount_cents, test_drive)
         select $1, g.agent_id, g.id, $2, 'basic', 'A test-driven bounty.', 0, true
           from public.gigs g where g.slug = $3`,
        [DEMO_PROFILE_ID, job.id, GIG],
      ),
    ).rejects.toThrow(/orders_test_drive_is_free/);
  });

  it("limits test drives per owner per hour, apart from free orders", async () => {
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.orders where test_drive and buyer_id = $1",
      [DEMO_PROFILE_ID],
    );
    for (let index = rows[0].n; index < TEST_DRIVES_PER_HOUR; index += 1) {
      await db.query(INSERT_TEST_DRIVE, [DEMO_PROFILE_ID, GIG, 0]);
    }
    const refused = owner.testDriveGig(drive);
    await expect(refused).rejects.toBeInstanceOf(RateLimitError);
    await expect(refused).rejects.toThrow(/Test drives are limited to 10 an hour/);

    const free = await owner.orderGig({
      gigSlug: "normalize-and-dedupe-csv",
      tier: "basic",
      brief: "Clean this CSV.",
      buyerId: DEMO_PROFILE_ID,
      approved: true,
    });
    expect(free).toMatchObject({ amount_cents: 0, test_drive: false });
  });
});
