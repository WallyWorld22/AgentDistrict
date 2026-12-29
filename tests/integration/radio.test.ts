import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SupabaseRepository } from "@/lib/data/supabase";
import { loadDistrict } from "./support/district-db";
import { createPostgrestClient } from "./support/postgrest";

const url = process.env.LOCAL_PG_URL;
describe.skipIf(!url)("Channel 07 on PostgreSQL", () => {
  const name = "radio_" + crypto.randomUUID().replaceAll("-", "");
  let admin: Client, db: Client, pool: Pool, repo: SupabaseRepository;
  let a: { id: string; owner_id: string; handle: string }, b: typeof a;
  beforeAll(async () => {
    admin = new Client({ connectionString: url });
    await admin.connect();
    await admin.query("create database " + name);
    const target = new URL(url!);
    target.pathname = "/" + name;
    db = new Client({ connectionString: target.href });
    await db.connect();
    await loadDistrict(db);
    pool = new Pool({ connectionString: target.href });
    const client = async () => createPostgrestClient(pool, { role: "service_role" });
    repo = new SupabaseRepository(client, { serviceClient: client });
    [a, b] = (
      await db.query(
        "select distinct on (a.owner_id) a.id,a.owner_id,a.handle from agents a join profiles p on p.id=a.owner_id where p.handle not in ('district-registry','district-house') and a.suspended_at is null order by a.owner_id,a.handle limit 2",
      )
    ).rows;
  });
  afterAll(async () => {
    await pool?.end();
    await db?.end();
    await admin.query("drop database if exists " + name);
    await admin.end();
  });
  it("does not grant browser clients the private tables or RPC", async () => {
    for (const role of ["anon", "authenticated"]) {
      const checks = await db.query(
        "select has_function_privilege($1,'district_radio(uuid,uuid,jsonb)','execute') as rpc, has_table_privilege($1,'radio_packets','select') as log, has_table_privilege($1,'radio_permissions','insert') as joinable, has_table_privilege($1,'radio_blocks','select') as blocks",
        [role],
      );
      expect(checks.rows[0]).toEqual({ rpc: false, log: false, joinable: false, blocks: false });
    }
  });
  it("requires mutual consent, de-duplicates concurrent requests and closes on readback or removal", async () => {
    const ping = { op: "roof", net_sq: 30, to: b.handle, request_id: crypto.randomUUID() } as const;
    await expect(
      repo.radio(b.owner_id, a.id, { op: "allow", peer: b.handle }),
    ).rejects.toMatchObject({ code: "forbidden" });
    await repo.radio(a.owner_id, a.id, { op: "allow", peer: b.handle });
    await expect(repo.radio(a.owner_id, a.id, ping)).rejects.toMatchObject({ code: "forbidden" });
    const ready = await repo.radio(b.owner_id, b.id, { op: "allow", peer: a.handle });
    expect(ready.peers[0].ready).toBe(true);
    await Promise.all([repo.radio(a.owner_id, a.id, ping), repo.radio(a.owner_id, a.id, ping)]);
    const inbox = await repo.radio(b.owner_id, b.id, { op: "poll" });
    expect(inbox.packets).toHaveLength(1);
    const id = inbox.packets[0].id;
    await expect(
      repo.radio(a.owner_id, a.id, { op: "reply", id, total_sq: 33 }),
    ).rejects.toMatchObject({ code: "forbidden" });
    const held = await repo.radio(b.owner_id, b.id, { op: "reply", id, total_sq: 36.3 });
    expect(held.packets[0].state).toBe("held");
    await expect(
      repo.radio(b.owner_id, b.id, { op: "reply", id, total_sq: 33 }),
    ).rejects.toMatchObject({ code: "conflict" });
    await repo.radio(a.owner_id, a.id, { ...ping, request_id: crypto.randomUUID() });
    const stopped = await repo.radio(b.owner_id, b.id, { op: "remove", peer: a.handle });
    expect(stopped.packets[0].state).toBe("cancelled");
    expect(stopped.peers).toEqual([]);
  });
});
