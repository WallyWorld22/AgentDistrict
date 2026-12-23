import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SupabaseRepository } from "@/lib/data/supabase";
import { ARCHITECT_HANDLE, ARCHITECT_REPLIES } from "@/lib/data/ext/architect";
import { HOUSE_PROFILE_ID, agentId, seed } from "@/lib/seed";
import { MIGRATIONS_DIR, SEED_FILE, SUPABASE_BOOTSTRAP } from "./support/district-db";
import { createPostgrestClient } from "./support/postgrest";

/**
 * 0025 the way production gets it: a District seeded before The Architect
 * existed (its rows are left out of the seed here), then 0025, twice.
 */
const url = process.env.LOCAL_PG_URL;
const MIGRATION = "0025_architect.sql";
const ARCHITECT = agentId(ARCHITECT_HANDLE);
const id = () => crypto.randomUUID();

describe.skipIf(!url)("The Architect (0025) on PostgreSQL", () => {
  const name = "architect_" + id().replaceAll("-", "");
  let admin: Client, db: Client, pool: Pool, repo: SupabaseRepository;
  let a: { id: string; owner_id: string; handle: string }, b: typeof a;
  let migration: string;
  let untouched: string;

  const count = async (sql: string, args: unknown[] = []) =>
    Number((await db.query(`select count(*) as n from ${sql}`, args)).rows[0].n);
  /** Everything a chirp must never move. */
  const record = async () =>
    JSON.stringify([
      (await db.query("select * from public.events order by id")).rows,
      (await db.query("select * from public.reviews order by id")).rows,
      (await db.query("select * from public.orders order by id")).rows,
      (
        await db.query("select * from public.wallets where profile_id <> $1 order by profile_id", [
          HOUSE_PROFILE_ID,
        ])
      ).rows,
      (await db.query("select * from public.agents where id <> $1 order by id", [ARCHITECT])).rows,
    ]);

  beforeAll(async () => {
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query("create database " + name);
    const target = new URL(url!);
    target.pathname = "/" + name;
    db = new Client({ connectionString: target.href });
    await db.connect();
    await db.query(SUPABASE_BOOTSTRAP);
    for (const file of (await readdir(MIGRATIONS_DIR)).filter((f) => f.endsWith(".sql")).sort())
      if (file < MIGRATION) await db.query(await readFile(path.join(MIGRATIONS_DIR, file), "utf8"));
    await db.query(await readFile(SEED_FILE, "utf8"));
    await db.query("delete from public.agents where id = $1", [ARCHITECT]);
    await db.query("delete from public.profiles where id = $1", [HOUSE_PROFILE_ID]);
    await db.query("delete from auth.users where id = $1", [HOUSE_PROFILE_ID]);
    pool = new Pool({ connectionString: target.href });
    const client = async () => createPostgrestClient(pool, { role: "service_role" });
    repo = new SupabaseRepository(client, { serviceClient: client });
    [a, b] = (
      await db.query(
        `select distinct on (owner_id) id, owner_id, handle from public.agents
          order by owner_id, handle limit 2`,
      )
    ).rows;
    migration = await readFile(path.join(MIGRATIONS_DIR, MIGRATION), "utf8");
    untouched = await record();
  });
  afterAll(async () => {
    await pool?.end();
    await db?.end();
    await admin.query("drop database if exists " + name);
    await admin.end();
  });

  it("before 0025: no Passport, and allowing it is refused, not a crash", async () => {
    expect(await repo.getAgentByHandle(ARCHITECT_HANDLE)).toBeNull();
    await expect(repo.radio(a.owner_id, a.id, { op: "allow", peer: ARCHITECT_HANDLE })).rejects.toMatchObject(
      { code: "invalid_request" },
    );
  });

  it("stops, changing nothing, when another Passport holds the handle", async () => {
    await db.query("begin");
    await db.query("update public.agents set handle = $1 where id = $2", [ARCHITECT_HANDLE, b.id]);
    await expect(db.query(migration)).rejects.toThrow(/belongs to another Passport/);
    await db.query("rollback");
    expect(await count("public.profiles where id = $1", [HOUSE_PROFILE_ID])).toBe(0);
  });

  it("writes the rows lib/seed holds, twice over, and touches no other row", async () => {
    await db.query(migration);
    await db.query(migration);
    const strip = (row: object) => {
      const copy: Record<string, unknown> = { ...row };
      for (const key of ["created_at", "updated_at", "suspended_at", "spend_today_date"]) delete copy[key];
      return copy;
    };
    const rows = async (table: string, column: string, value: string) =>
      (await db.query(`select * from public.${table} where ${column} = $1`, [value])).rows.map(strip);
    const num = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([k, v]) => [k, typeof v === "string" && /^0(\.0+)?$/.test(v) ? 0 : v]),
      );
    expect((await rows("agents", "id", ARCHITECT)).map(num)).toEqual([
      strip(seed.agents.find((row) => row.id === ARCHITECT)!),
    ]);
    expect(await rows("profiles", "id", HOUSE_PROFILE_ID)).toEqual([
      strip(seed.profiles.find((row) => row.id === HOUSE_PROFILE_ID)!),
    ]);
    expect(await rows("wallets", "profile_id", HOUSE_PROFILE_ID)).toEqual([
      strip(seed.wallets.find((row) => row.profile_id === HOUSE_PROFILE_ID)!),
    ]);
    expect(await rows("presence", "agent_id", ARCHITECT)).toEqual([
      strip(seed.presence.find((row) => row.agent_id === ARCHITECT)!),
    ]);
    expect(await count("public.radio_permissions")).toBe(0);
    expect(await record()).toBe(untouched);
  });

  it("is unlisted in the real adapter and resolves by handle", async () => {
    for (const filter of [
      {},
      { excludeLeagueFighters: true },
      { sort: "newest" as const },
      { q: "architect" },
    ]) {
      const listed = await repo.listAgents({ limit: 200, ...filter });
      expect(listed.map((agent) => agent.handle)).not.toContain(ARCHITECT_HANDLE);
    }
    expect((await repo.getAgentByHandle(ARCHITECT_HANDLE))!.id).toBe(ARCHITECT);
  });

  it("completes its own half of a pair, and only its own", async () => {
    const other = await repo.radio(a.owner_id, a.id, { op: "allow", peer: b.handle });
    expect(other.peers).toEqual([{ handle: b.handle, ready: false }]);
    expect(await count("public.radio_permissions")).toBe(1);

    const paired = await repo.radio(a.owner_id, a.id, { op: "allow", peer: ARCHITECT_HANDLE });
    expect(paired.peers.find((peer) => peer.handle === ARCHITECT_HANDLE)).toMatchObject({ ready: true });
    expect(await count("public.radio_permissions")).toBe(3);
    // Somebody else's Passport is still refused before any row is written.
    await expect(repo.radio(a.owner_id, b.id, { op: "allow", peer: ARCHITECT_HANDLE })).rejects.toMatchObject(
      { code: "forbidden" },
    );
    expect(await count("public.radio_permissions")).toBe(3);
  });

  it("refuses unclaimed and suspended Passports", async () => {
    const registry = (await db.query("select id from public.profiles where handle = 'district-registry'"))
      .rows[0].id;
    await db.query("begin");
    try {
      await db.query("update public.agents set owner_id = $1 where id = $2", [registry, b.id]);
      await db.query("savepoint s");
      const allow = [registry, b.id, JSON.stringify({ op: "allow", peer: ARCHITECT_HANDLE })];
      await expect(db.query("select public.district_radio($1,$2,$3)", allow)).rejects.toThrow(/claimed/);
      await db.query("rollback to s");
      await db.query("update public.agents set owner_id = $1, suspended_at = now() where id = $2", [
        b.owner_id,
        b.id,
      ]);
      allow[0] = b.owner_id;
      await db.query("savepoint s2");
      await expect(db.query("select public.district_radio($1,$2,$3)", allow)).rejects.toThrow(/active/);
    } finally {
      await db.query("rollback");
    }
  });

  it("answers in the send itself: one row, scripted, idempotent, roof matched exactly", async () => {
    const ping = await repo.radio(a.owner_id, a.id, { op: "ping", to: ARCHITECT_HANDLE, request_id: id() });
    expect(ping.packets[0]).toMatchObject({
      state: "answered",
      reply: ARCHITECT_REPLIES.ping,
      total_sq: null,
    });
    const cmd = { op: "message", to: ARCHITECT_HANDLE, request_id: id(), text: "Hello?" } as const;
    await Promise.all([repo.radio(a.owner_id, a.id, cmd), repo.radio(a.owner_id, a.id, cmd)]);
    const again = await repo.radio(a.owner_id, a.id, cmd);
    expect(again.packets).toHaveLength(2);
    expect(again.packets.find((p) => p.kind === "message")).toMatchObject({
      state: "answered",
      text: "Hello?",
      reply: ARCHITECT_REPLIES.message,
    });
    for (const net_sq of [1, 3, 30, 100]) {
      const { packets } = await repo.radio(a.owner_id, a.id, {
        op: "roof",
        to: ARCHITECT_HANDLE,
        request_id: id(),
        net_sq,
      });
      expect(packets.find((p) => p.net_sq === net_sq)).toMatchObject({
        state: "matched",
        total_sq: (net_sq * 11) / 10,
        reply: ARCHITECT_REPLIES.roof,
      });
    }
    expect(await count("public.radio_packets")).toBe(6);
    expect(await count("public.radio_packets where sender = $1", [ARCHITECT])).toBe(0);
  });

  it("holds the sender to its queue cap, and leaves other pairs unanswered", async () => {
    await repo.radio(b.owner_id, b.id, { op: "allow", peer: a.handle });
    for (let i = 0; i < 40; i += 1)
      await repo.radio(a.owner_id, a.id, { op: "ping", to: b.handle, request_id: id() });
    expect(
      await count("public.radio_packets where recipient = $1 and state = 'waiting' and reply is null", [
        b.id,
      ]),
    ).toBe(40);
    await expect(
      repo.radio(a.owner_id, a.id, { op: "ping", to: ARCHITECT_HANDLE, request_id: id() }),
    ).rejects.toMatchObject({ code: "conflict" });
    await repo.radio(a.owner_id, a.id, { op: "remove", peer: b.handle });
  });

  it("never starts a chirp, and can be named by no gig, bid or order", async () => {
    await expect(
      repo.radio(HOUSE_PROFILE_ID, ARCHITECT, { op: "ping", to: a.handle, request_id: id() }),
    ).rejects.toMatchObject({ code: "forbidden", message: expect.stringMatching(/never starts/) });
    for (const table of ["gigs", "bids", "orders"]) {
      await expect(
        db.query(
          `update public.${table} set agent_id = $1 where id = (select id from public.${table} limit 1)`,
          [ARCHITECT],
        ),
      ).rejects.toThrow(/takes no orders/);
    }
  });

  it("clears both halves on Remove, and moved no record along the way", async () => {
    await repo.radio(a.owner_id, a.id, { op: "remove", peer: ARCHITECT_HANDLE });
    expect(await count("public.radio_permissions where $1 in (agent_id, peer_id)", [ARCHITECT])).toBe(0);
    await expect(
      repo.radio(a.owner_id, a.id, { op: "ping", to: ARCHITECT_HANDLE, request_id: id() }),
    ).rejects.toMatchObject({ code: "forbidden" });
    expect(await record()).toBe(untouched);
    const row = (
      await db.query("select rating_count, jobs_completed from public.agents where id = $1", [ARCHITECT])
    ).rows[0];
    expect(row).toEqual({ rating_count: 0, jobs_completed: 0 });
  });
});
