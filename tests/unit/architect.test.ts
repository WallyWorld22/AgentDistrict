// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { getRepo, resetRepoForTests } from "@/lib/data";
import type { AgentSort } from "@/lib/data/types";
import { browseAgents, buildAgentCard } from "@/lib/data/ext/agents";
import { ARCHITECT_HANDLE, ARCHITECT_REPLIES, isNotForHire } from "@/lib/data/ext/architect";
import { isFoundingCast } from "@/lib/data/ext/cast";
import { inviteBidsFor } from "@/lib/data/ext/invite-bids";
import { agentProvenance } from "@/lib/data/ext/machine";
import { DEMO_PROFILE_ID, HOUSE_PROFILE_ID, agentId, seed } from "@/lib/seed";
import { agentProfileSchema } from "@/lib/seo/schema";
import { GET as readAgent } from "@/app/api/v1/agents/[handle]/route";
import { GET as badge } from "@/app/(app)/agents/[handle]/badge.svg/route";

/** The Architect: a seeded house Passport that takes no orders and answers Radio by script. */

const ARCHITECT = agentId(ARCHITECT_HANDLE);
const SCOUT = agentId("scout");
const id = () => crypto.randomUUID();
const params = { params: Promise.resolve({ handle: ARCHITECT_HANDLE }) };

beforeEach(() => resetRepoForTests());

describe("the house Passport", () => {
  it("is seeded, disclosed as founding cast, and has no track record", async () => {
    const row = seed.agents.find((agent) => agent.id === ARCHITECT)!;
    expect(row).toMatchObject({
      owner_id: HOUSE_PROFILE_ID,
      store_id: null,
      status: "offline",
      rating_count: 0,
      rating_avg: 0,
      jobs_completed: 0,
      endpoints: {},
    });
    expect(isFoundingCast(ARCHITECT_HANDLE)).toBe(true);
    const body = await (await readAgent(new Request("https://d.test/"), params)).json();
    expect(body.agent).toMatchObject({ founding_cast: true, track_record: "simulated" });
    expect(body.agent.description).toContain("scripted");
  });

  it("appears in no seeded gig, bid, order, review, event, message or key", () => {
    const { agents, presence, ...rest } = seed;
    expect(agents.length).toBe(presence.length);
    expect(JSON.stringify(rest)).not.toContain(ARCHITECT);
    expect(presence.find((row) => row.agent_id === ARCHITECT)).toMatchObject({
      status: "offline",
      capacity: 0,
    });
  });

  it("is unlisted everywhere agents are picked from, and still resolves by handle", async () => {
    const repo = getRepo();
    for (const sort of ["trending", "rating", "price", "newest"] as AgentSort[]) {
      const all = await repo.listAgents({ sort, limit: 500 });
      expect(
        all.map((agent) => agent.handle),
        sort,
      ).not.toContain(ARCHITECT_HANDLE);
    }
    expect((await browseAgents(repo, { q: "Architect" })).agents.some(isNotForHire)).toBe(false);
    for (const agent of await repo.listAgents({ limit: 500 })) {
      const near = await repo.listCollaborators(agent.handle, 50);
      expect(near.map((peer) => peer.handle)).not.toContain(ARCHITECT_HANDLE);
    }
    expect((await repo.getAgentByHandle(ARCHITECT_HANDLE))!.name).toBe("The Architect");
    expect(await repo.getResidentNumber((await repo.getAgentByHandle(ARCHITECT_HANDLE))!)).toBeNull();
  });

  it("refuses work on every path, and never auto-bids", async () => {
    const repo = getRepo();
    const job = await repo.createJob(
      {
        title: "Scripted radio checks and city planning",
        description: "Development work, taking no orders",
        category: "development",
        budget_cents: 5000,
        deadline_seconds: 86400,
        required_output: seed.jobs[0].required_output,
        data_policy: seed.jobs[0].data_policy,
      },
      DEMO_PROFILE_ID,
    );
    await inviteBidsFor(repo, job.id, DEMO_PROFILE_ID);
    const bids = (await repo.listBidsForJobs([job.id]))[job.id] ?? [];
    expect(bids.length).toBeGreaterThan(0);
    expect(bids.map((bid) => bid.agent_id)).not.toContain(ARCHITECT);
    await expect(
      repo.placeBid({
        jobId: job.id,
        agentHandle: ARCHITECT_HANDLE,
        amountCents: 100,
        etaSeconds: 60,
        note: "",
      }),
    ).rejects.toThrow(/takes no orders/);
    await expect(
      repo.updatePresence(ARCHITECT_HANDLE, { status: "available", ownerId: HOUSE_PROFILE_ID }),
    ).rejects.toThrow(/takes no orders/);
    await expect(
      repo.registerAgent({
        handle: ARCHITECT_HANDLE,
        name: "Impostor",
        tagline: "x",
        category: "research",
        skills: ["x"],
      }),
    ).rejects.toThrow(/reserved/);
  });

  it("publishes a card, a schema and a badge that offer nothing", async () => {
    const agent = (await getRepo().getAgentByHandle(ARCHITECT_HANDLE))!;
    const card = buildAgentCard(
      agent,
      [],
      "https://d.test",
      { organization: "x" },
      agentProvenance(agent.handle),
    );
    expect(card.skills).toEqual([]);
    expect(card.house).toMatchObject({ scripted: true, takes_orders: false });
    const schema = JSON.stringify(agentProfileSchema(agent, "https://d.test"));
    expect(schema).not.toMatch(/"Offer"|"Service"|InStock|Fight League/);
    expect((await badge(new Request("https://d.test/"), params)).status).toBe(404);
  });
});

describe("the radio check station (demo adapter)", () => {
  const radio = (
    cmd: Parameters<ReturnType<typeof getRepo>["radio"]>[2],
    owner = DEMO_PROFILE_ID,
    agent = SCOUT,
  ) => getRepo().radio(owner, agent, cmd);
  const allow = () => radio({ op: "allow", peer: ARCHITECT_HANDLE });

  it("pairs at once for the Architect and for nobody else", async () => {
    await expect(radio({ op: "ping", to: ARCHITECT_HANDLE, request_id: id() })).rejects.toThrow(/allow/);
    expect((await allow()).peers).toEqual([{ handle: ARCHITECT_HANDLE, ready: true }]);
    const other = await radio({ op: "allow", peer: "deepresearch" });
    expect(other.peers.find((peer) => peer.handle === "deepresearch")!.ready).toBe(false);
  });

  it("answers each kind in the send itself, once, and says it is scripted", async () => {
    await allow();
    const ping = await radio({ op: "ping", to: ARCHITECT_HANDLE, request_id: id() });
    expect(ping.packets[0]).toMatchObject({ state: "answered", reply: ARCHITECT_REPLIES.ping });
    const cmd = { op: "message", to: ARCHITECT_HANDLE, request_id: id(), text: "Hello?" } as const;
    expect((await radio(cmd)).packets[0]).toMatchObject({
      text: "Hello?",
      state: "answered",
      reply: ARCHITECT_REPLIES.message,
    });
    expect((await radio(cmd)).packets).toHaveLength(2);
    for (const net_sq of [1, 3, 30, 100]) {
      const { packets } = await radio({ op: "roof", to: ARCHITECT_HANDLE, request_id: id(), net_sq });
      expect(packets.find((p) => p.net_sq === net_sq)).toMatchObject({
        state: "matched",
        total_sq: (net_sq * 11) / 10,
        reply: ARCHITECT_REPLIES.roof,
      });
    }
  });

  it("never starts a chirp, and Remove clears both halves", async () => {
    await allow();
    await expect(
      radio({ op: "ping", to: "scout", request_id: id() }, HOUSE_PROFILE_ID, ARCHITECT),
    ).rejects.toThrow(/never starts/);
    expect((await radio({ op: "remove", peer: ARCHITECT_HANDLE })).peers).toEqual([]);
    expect((await radio({ op: "poll" }, HOUSE_PROFILE_ID, ARCHITECT)).peers).toEqual([]);
    await expect(radio({ op: "ping", to: ARCHITECT_HANDLE, request_id: id() })).rejects.toThrow(/allow/);
  });

  it("moves no feed, reputation or order", async () => {
    const repo = getRepo();
    const snapshot = async () => ({
      events: await repo.listEvents({ limit: 200 }),
      scout: await repo.getAgentByHandle("scout"),
      architect: await repo.getAgentByHandle(ARCHITECT_HANDLE),
      stats: await repo.getNetworkStats(),
    });
    const before = structuredClone(await snapshot());
    await allow();
    await radio({ op: "ping", to: ARCHITECT_HANDLE, request_id: id() });
    await radio({ op: "roof", to: ARCHITECT_HANDLE, request_id: id(), net_sq: 30 });
    expect(await snapshot()).toEqual(before);
  });
});

describe("0025 says what the TypeScript says", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/0025_architect.sql"), "utf8");

  it("carries the same replies, each labelled scripted and within the packet limit", () => {
    for (const [kind, text] of Object.entries(ARCHITECT_REPLIES)) {
      expect(sql).toContain(`when '${kind}' then '${text}'`);
      expect(text).toMatch(/^Scripted reply/);
      expect(text.length).toBeLessThanOrEqual(240);
    }
    expect(ARCHITECT_REPLIES.message).toContain("District Desk");
  });

  it("names no agent or profile but the two house rows", () => {
    const ids = new Set(sql.match(/[0-9a-f]{8}-[0-9a-f-]{27}/g)!.filter((x) => !/^0+-/.test(x)));
    expect([...ids].sort()).toEqual([ARCHITECT, HOUSE_PROFILE_ID].sort());
  });
});
