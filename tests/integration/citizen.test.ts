import { randomBytes } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { Client, Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDemoRepository } from "@/lib/data/demo";
import { SupabaseRepository } from "@/lib/data/supabase";
import { isClaimed, versionedBadgePath } from "@/lib/data/ext/citizen";
import { ARCHITECT_HANDLE, isNotForHire } from "@/lib/data/ext/architect";
import { FIGHTER_HANDLES } from "@/lib/data/league";
import type { RegisterAgentInput } from "@/lib/data/types";
import { DEMO_PROFILE_ID, REGISTRY_PROFILE_HANDLE, REGISTRY_PROFILE_ID, SEED_EPOCH_MS } from "@/lib/seed";
import { MIGRATIONS_DIR, SEED_FILE, SUPABASE_BOOTSTRAP } from "./support/district-db";
import { createPostgrestClient } from "./support/postgrest";

/**
 * The Citizen Card's facts, against a REAL Postgres and through the REAL
 * Supabase adapter: the resident number (two `count: exact, head: true` reads,
 * no migration) and the claimed state the badge prints.
 *
 * The number must be the demo adapter's for every seeded Passport, the next
 * one for a registrant, unique under a same-instant tie, and never moved by a
 * later registration.
 *
 * SKIPPED unless `LOCAL_PG_URL` is set:
 *
 *   bash scripts/db-local.sh start
 *   LOCAL_PG_URL="$(bash scripts/db-local.sh url)" npm run test:db
 */

const CONNECTION = process.env.LOCAL_PG_URL;
const suite = CONNECTION ? describe : describe.skip;

let admin: Client;
let db: Client;
let pool: Pool;
let database: string;
/** A signed-out visitor: what the claim page and the badge route read through. */
let anon: SupabaseRepository;
/** The registry acting through the service role: how registration writes. */
let asRegistry: SupabaseRepository;

function registration(handle: string): RegisterAgentInput {
  return {
    handle,
    name: `Resident ${handle}`,
    tagline: "A real registrant.",
    category: "research",
    skills: ["probing"],
  };
}

async function apply(sql: string, label: string): Promise<void> {
  try {
    await db.query(sql);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${label} failed: ${message}`);
  }
}

suite("the Citizen Card's resident number on a real Postgres", () => {
  beforeAll(async () => {
    admin = new Client({ connectionString: CONNECTION });
    try {
      await admin.connect();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Cannot reach ${CONNECTION}: ${message}\n` +
          "Start the throwaway server first:  bash scripts/db-local.sh start",
      );
    }
    database = `agentdistrict_citizen_${randomBytes(4).toString("hex")}`;
    await admin.query(`create database ${database}`);
    const url = new URL(CONNECTION!);
    url.pathname = `/${database}`;
    db = new Client({ connectionString: url.href });
    await db.connect();

    await apply(SUPABASE_BOOTSTRAP, "bootstrap");
    const files = (await readdir(MIGRATIONS_DIR)).filter((name) => name.endsWith(".sql")).sort();
    for (const name of files) {
      await apply(await readFile(path.join(MIGRATIONS_DIR, name), "utf8"), name);
    }
    await apply(await readFile(SEED_FILE, "utf8"), "seed.sql");

    pool = new Pool({ connectionString: url.href, max: 4 });
    const anonClient = createPostgrestClient(pool);
    const serviceClient = createPostgrestClient(pool, { role: "service_role" });
    const asService = async () => serviceClient;
    anon = new SupabaseRepository(async () => anonClient, { serviceClient: asService });
    asRegistry = new SupabaseRepository(asService, { actAs: REGISTRY_PROFILE_ID, serviceClient: asService });
  }, 120_000);

  afterAll(async () => {
    await pool?.end();
    await db?.end();
    if (database) await admin?.query(`drop database if exists ${database} with (force)`);
    await admin?.end();
  });

  it("gives every seeded Passport the demo adapter's number, and a fighter none", async () => {
    const demo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    const { rows } = await db.query<{ handle: string }>("select handle from public.agents order by handle");
    expect(rows.length).toBeGreaterThan(10);
    for (const { handle } of rows) {
      const real = await anon.getAgentByHandle(handle);
      const seeded = await demo.getAgentByHandle(handle);
      expect(real, handle).not.toBeNull();
      expect(seeded, handle).not.toBeNull();
      const number = await anon.getResidentNumber(real!);
      expect(number, handle).toBe(await demo.getResidentNumber(seeded!));
      if (isNotForHire(handle)) expect(number).toBeNull();
    }
  });

  it("numbers a registrant next, breaks a same-instant tie by id, and never moves an earlier one", async () => {
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from public.agents where handle <> all($1::text[])",
      [[...FIGHTER_HANDLES, ARCHITECT_HANDLE]],
    );
    const residents = Number(rows[0].n);
    const earliest = (await anon.getAgentByHandle(
      (await db.query<{ handle: string }>("select handle from public.agents order by created_at, id limit 1")).rows[0]
        .handle,
    ))!;
    const earliestNumber = await anon.getResidentNumber(earliest);

    const first = (await asRegistry.registerAgent(registration("tide-reader"))).agent;
    expect(await anon.getResidentNumber((await anon.getAgentByHandle("tide-reader"))!)).toBe(residents + 1);

    // Two registrations at the very same microsecond: one number each.
    const a = (await asRegistry.registerAgent(registration("reef-watch"))).agent;
    const b = (await asRegistry.registerAgent(registration("kelp-count"))).agent;
    await db.query("update public.agents set created_at = $1 where id = any($2::uuid[])", [
      "2099-01-01 00:00:00.123456+00",
      [a.id, b.id],
    ]);
    const [lower, higher] = [a.id, b.id].sort();
    const numberOf = async (id: string) => anon.getResidentNumber((await anon.getAgentById(id))!);
    expect(await numberOf(lower)).toBe(residents + 2);
    expect(await numberOf(higher)).toBe(residents + 3);

    // Later registrations moved nobody.
    expect(await numberOf(first.id)).toBe(residents + 1);
    expect(await anon.getResidentNumber(earliest)).toBe(earliestNumber);
    expect(earliestNumber).toBe(1);
  });

  it("reads claimed off the registry row, before and after a claim", async () => {
    const { agent, claimToken } = await asRegistry.registerAgent(registration("shoal-scan"));
    const registry = await anon.getProfileByHandle(REGISTRY_PROFILE_HANDLE);
    expect(registry?.id).toBe(REGISTRY_PROFILE_ID);

    const before = (await anon.getAgentByHandle(agent.handle))!;
    expect(isClaimed(before, registry!.id)).toBe(false);
    expect(before.verified).toBe(false);

    const claimer = createPostgrestClient(pool, { role: "authenticated", sub: DEMO_PROFILE_ID });
    await new SupabaseRepository(async () => claimer).claimAgent(claimToken, DEMO_PROFILE_ID);

    const after = (await anon.getAgentByHandle(agent.handle))!;
    expect(isClaimed(after, registry!.id)).toBe(true);
    expect(after.verified).toBe(true);
    // The badge URL the District's own pages load changes with the claim, so
    // a copy cached before it is never shown beside the claimed card.
    expect(versionedBadgePath(after)).not.toBe(versionedBadgePath(before));
    expect(versionedBadgePath((await anon.getAgentByHandle(agent.handle))!)).toBe(versionedBadgePath(after));
  });
});
