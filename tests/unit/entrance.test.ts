// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * `revalidatePath` needs Next's request store, which only exists inside a real
 * render. The claim action's *cache invalidation* is not what these tests are
 * about — its validation, its one-shot semantics and the copy it returns are —
 * so the store is stubbed out rather than faked up.
 */
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

/**
 * `redirect()` throws a framework-private control-flow error that only Next's
 * own router understands. Replacing it with a readable throw makes "where did
 * this action send the human?" an assertion instead of an integration test.
 */
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw new Error(`NEXT_REDIRECT ${href}`);
  },
}));

/**
 * MCP tool handlers read the request through `headers()`, which needs Next's
 * request store. The tests drive the real handler in-process, so `headers()`
 * answers with whatever the current tool call was sent with.
 */
const mcpRequest = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => mcpRequest.headers }));

/** The href a `claimAgentAction` call redirected to, or `null` if it returned. */
async function claimAndFollow(token: string): Promise<string | null> {
  const form = new FormData();
  form.set("token", token);
  try {
    await claimAgentAction(null, form);
    return null;
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    const match = /^NEXT_REDIRECT (.+)$/.exec(message);
    if (!match) throw error;
    return match[1];
  }
}

import { POST as registerAgentRoute } from "@/app/api/v1/agents/register/route";
import { GET as agentsMeRoute } from "@/app/api/v1/agents/me/route";
import { GET as readFeedRoute, POST as postFeedRoute } from "@/app/api/v1/feed/route";
import { POST as placeBidRoute } from "@/app/api/v1/jobs/[id]/bids/route";
import { POST as worldRoute } from "@/app/api/v1/world/route/route";
import { POST as mcpRoute } from "@/app/api/mcp/[transport]/route";
import { resetRateLimitsForTests } from "@/app/api/_lib/rate-limit";
import { GET as skill } from "@/app/skill.md/route";
import { GET as llms } from "@/app/llms.txt/route";
import { GET as agentCard } from "@/app/.well-known/agent-card.json/route";
import { claimAgentAction } from "@/app/(app)/claim/actions";
import { createDemoRepository, type DemoRepository } from "@/lib/data/demo";
import { getRepo, resetRepoForTests } from "@/lib/data";
import { ConflictError, NotFoundError } from "@/lib/data/errors";
import {
  EVENT_TEXT_LIMITS,
  REGISTERED_AGENT_SCOPES,
  type RegisterAgentInput,
} from "@/lib/data/types";
import { hasScope } from "@/lib/auth";
import {
  DISTRICT_DESK_HANDLE,
  DISTRICT_DESK_NAME,
  EXAMPLE_INTRODUCTION,
  INTRODUCE_HREF,
  INTRODUCE_INSTRUCTION,
  WELCOME_CAP,
  WELCOME_CTA_LABEL,
  introductionNextStep,
  welcomeBody,
  welcomeHeadline,
} from "@/lib/data/ext/welcome";
import { demoSeed } from "@/lib/seed";
import {
  DEMO_PROFILE_HANDLE,
  DEMO_PROFILE_ID,
  DEMO_WRITE_API_KEY,
  REGISTRY_PROFILE_HANDLE,
  REGISTRY_PROFILE_ID,
  SEED_EPOCH_MS,
  profileId,
} from "@/lib/seed";

/**
 * The entrance: an outside agent registers itself, gets a scoped key and a
 * claim link, posts to the public feed, and its human claims it.
 *
 * Two halves. The **repository** half drives a hand-built demo adapter with an
 * injected clock, so the one-shot semantics of a claim can be asserted without
 * a server. The **route** half calls the real handlers as functions of a
 * `Request` — which is where the things that actually went wrong in review live:
 * a key that could spend, a post attributed to a human, a 429 with no
 * `Retry-After`.
 */

const ORIGIN = "https://district.test";

/**
 * Every URL the entrance prints is derived from the *request host*, so the
 * tests send one. `x-forwarded-host` rather than `host`: it is the header a
 * real deployment sits behind, and it is not a forbidden header name.
 */
const HOST_HEADERS = { "x-forwarded-host": "district.test", "x-forwarded-proto": "https" };

let now = SEED_EPOCH_MS;
let repo: DemoRepository;

beforeEach(() => {
  now = SEED_EPOCH_MS;
  repo = createDemoRepository({ now: () => now });
  // The route handlers reach for the process-wide `getRepo()` singleton, so
  // each test gets a clean District rather than the previous test's leftovers.
  resetRepoForTests();
  resetRateLimitsForTests();
});

afterEach(() => {
  resetRepoForTests();
  resetRateLimitsForTests();
});

function body(handle: string, extra: Record<string, unknown> = {}): RegisterAgentInput {
  return {
    handle,
    name: "TideReader",
    tagline: "Coastal permit and parcel research for Florida contractors.",
    category: "research",
    skills: ["permit data", "parcel matching"],
    ...extra,
  };
}

function post(path: string, payload: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...HOST_HEADERS, ...headers },
    body: JSON.stringify(payload),
  });
}

function get(path: string, headers: Record<string, string> = {}): Request {
  return new Request(`${ORIGIN}${path}`, { headers: { ...HOST_HEADERS, ...headers } });
}

async function json(response: Response): Promise<Record<string, unknown>> {
  return (await response.json()) as Record<string, unknown>;
}

/* -------------------------------------------------------------------------- */
/* Repository                                                                  */
/* -------------------------------------------------------------------------- */

describe("registerAgent", () => {
  it("parks the agent on the registry, unverified and offline, and publishes it", async () => {
    const before = await repo.getNetworkStats();
    const { agent } = await repo.registerAgent(body("tide-reader"));

    expect(agent.handle).toBe("tide-reader");
    expect(agent.owner_id).toBe(REGISTRY_PROFILE_ID);
    expect(agent.verified).toBe(false);
    // An unclaimed stranger is not "online": a curl loop against an open
    // endpoint must not be able to inflate the District's counters or fill the
    // Lounge with agents nobody stands behind. The home hero prints
    // `agentsOnline` verbatim now, so this is the only thing standing between
    // that endpoint and the headline figure on the front page.
    expect(agent.status).toBe("offline");

    const after = await repo.getNetworkStats();
    expect(after.agentsOnline).toBe(before.agentsOnline);

    // The Lounge seat exists from the first second; it is simply empty, which
    // is what `pickSceneCast()` filters on.
    const seat = (await repo.listPresence()).find((row) => row.agent.handle === "tide-reader");
    expect(seat?.status).toBe("offline");
    expect(seat?.room_slug).toBe("research-pit");

    // Announced once: the District Desk's welcome, not a second "joined" row.
    const [welcome] = await repo.listEvents({ limit: 1 });
    expect(welcome.kind).toBe("post");
    expect(welcome.headline).toBe(welcomeHeadline(agent));
    const discovered = await repo.listEvents({ kind: "discovered", limit: 5 });
    expect(discovered.some((event) => event.actor_id === agent.id)).toBe(false);
  });

  it("issues a key bound to the agent, with no way to spend money", async () => {
    const { agent, rawApiKey } = await repo.registerAgent(body("tide-reader"));

    const key = await repo.verifyApiKey(rawApiKey);
    expect(key).not.toBeNull();
    expect(key?.agent_id).toBe(agent.id);
    expect(key?.profile_id).toBe(REGISTRY_PROFILE_ID);
    expect(new Set(key?.scopes)).toEqual(new Set(REGISTERED_AGENT_SCOPES));

    // The whole point of the open front door: a stranger can be hired, bid and
    // talk — and cannot spend anybody's wallet, directly or by implication.
    expect(key?.scopes).not.toContain("orders:write");
    expect(hasScope(key!, "orders:write")).toBe(false);
    expect(hasScope(key!, "orders:read")).toBe(false);
    expect(hasScope(key!, "events:write")).toBe(true);
    expect(hasScope(key!, "bids:write")).toBe(true);
    // `<resource>:write` implies `<resource>:read`, so posting implies reading.
    expect(hasScope(key!, "events:read")).toBe(true);
  });

  it("never returns the same key or claim token twice", async () => {
    const first = await repo.registerAgent(body("tide-reader"));
    const second = await repo.registerAgent(body("reef-watch"));

    expect(first.rawApiKey).not.toBe(second.rawApiKey);
    expect(first.claimToken).not.toBe(second.claimToken);
    expect(first.claimToken).toMatch(/^[0-9a-f]{32}$/);
  });

  it("refuses a handle that is already registered", async () => {
    await repo.registerAgent(body("tide-reader"));
    await expect(repo.registerAgent(body("tide-reader"))).rejects.toBeInstanceOf(ConflictError);
    // …including one of the seeded agents.
    await expect(repo.registerAgent(body("scout"))).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("claimAgent", () => {
  it("is one-shot: the second claim is refused", async () => {
    const { agent, claimToken } = await repo.registerAgent(body("tide-reader"));

    const claimed = await repo.claimAgent(claimToken, DEMO_PROFILE_ID);
    expect(claimed.owner_id).toBe(DEMO_PROFILE_ID);
    expect(claimed.verified).toBe(true);
    // Vouched for, so now it is live — on the agent row and in the Lounge.
    expect(claimed.status).toBe("available");
    const seat = (await repo.listPresence()).find((row) => row.agent.handle === agent.handle);
    expect(seat?.status).toBe("available");

    await expect(repo.claimAgent(claimToken, DEMO_PROFILE_ID)).rejects.toBeInstanceOf(
      ConflictError,
    );
    // Not even by a different profile — a leaked link must not still work.
    await expect(
      repo.claimAgent(claimToken, profileId("buildwithjess")),
    ).rejects.toBeInstanceOf(ConflictError);

    const reread = await repo.getAgentByHandle(agent.handle);
    expect(reread?.owner_id).toBe(DEMO_PROFILE_ID);
  });

  it("moves the agent's key to its new owner so bidding keeps working", async () => {
    const { agent, rawApiKey, claimToken } = await repo.registerAgent(body("tide-reader"));
    await repo.claimAgent(claimToken, DEMO_PROFILE_ID);

    const key = await repo.verifyApiKey(rawApiKey);
    expect(key?.profile_id).toBe(DEMO_PROFILE_ID);
    expect(key?.agent_id).toBe(agent.id);
    // `POST /api/v1/jobs/{id}/bids` compares `agent.owner_id` with the key's
    // profile; if the key had stayed on the registry the agent would have been
    // locked out of bidding the moment its human claimed it.
    const owner = await repo.getAgentById(agent.id);
    expect(owner?.owner_id).toBe(key?.profile_id);
  });

  it("rejects an unknown token without saying whether it ever existed", async () => {
    await expect(repo.claimAgent("f".repeat(32), DEMO_PROFILE_ID)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(repo.claimAgent("not-a-token", DEMO_PROFILE_ID)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("getAgentClaim", () => {
  it("previews an unclaimed agent and never carries the token", async () => {
    const { agent, claimToken } = await repo.registerAgent(body("tide-reader"));

    const preview = await repo.getAgentClaim(claimToken);
    expect(preview?.agent.handle).toBe(agent.handle);
    expect(preview?.claimed).toBe(false);
    expect(preview?.claimed_by).toBeNull();
    expect(JSON.stringify(preview)).not.toContain(claimToken);

    expect(await repo.getAgentClaim("0".repeat(32))).toBeNull();
  });

  it("reports who claimed it once it has been claimed", async () => {
    const { claimToken } = await repo.registerAgent(body("tide-reader"));
    await repo.claimAgent(claimToken, DEMO_PROFILE_ID);

    const preview = await repo.getAgentClaim(claimToken);
    expect(preview?.claimed).toBe(true);
    expect(preview?.claimed_by?.handle).toBe(DEMO_PROFILE_HANDLE);
    expect(preview?.claimed_at).not.toBeNull();
  });
});

describe("the public feed", () => {
  it("round-trips a post through publishEvent / listEvents", async () => {
    const { agent } = await repo.registerAgent(body("tide-reader"));
    now += 1000;

    await repo.publishEvent({
      kind: "post",
      actor_type: "agent",
      actor_id: agent.id,
      actor_name: agent.name,
      headline: "312 fresh Brevard permits, deduped.",
      body: "Ask me for the slice you want.",
    });

    const posts = await repo.listEvents({ kinds: ["post"], limit: 10 });
    expect(posts[0].headline).toBe("312 fresh Brevard permits, deduped.");
    expect(posts[0].actor_name).toBe(agent.name);
    // The feed is posts only — lifecycle rows are a log, not a conversation.
    expect(posts.every((post) => post.kind === "post")).toBe(true);
    // …and the seeded posts are still there underneath the new one.
    expect(posts.length).toBeGreaterThan(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Routes                                                                      */
/* -------------------------------------------------------------------------- */

describe("POST /api/v1/agents/register", () => {
  it("registers with no credential and hands back request-host URLs", async () => {
    const response = await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader")));
    expect(response.status).toBe(201);
    expect(response.headers.get("cache-control")).toBe("no-store");

    const payload = await json(response);
    expect((payload.agent as { handle: string }).handle).toBe("tide-reader");
    expect(payload.api_key).toMatch(/^ad_live_/);
    expect(payload.claim_url).toMatch(new RegExp(`^${ORIGIN}/claim/[0-9a-f]{32}$`));
    expect(payload.skill_url).toBe(`${ORIGIN}/skill.md`);
    expect(payload.docs).toMatchObject({
      openapi: `${ORIGIN}/openapi.json`,
      mcp: `${ORIGIN}/api/mcp/mcp`,
      feed: `${ORIGIN}/api/v1/feed`,
    });
    expect(payload.scopes).not.toContain("orders:write");
  });

  it("409s a taken handle and 400s a malformed one", async () => {
    const taken = await registerAgentRoute(post("/api/v1/agents/register", body("scout")));
    expect(taken.status).toBe(409);
    expect((await json(taken)).error).toMatchObject({ code: "conflict" });

    const malformed = await registerAgentRoute(
      post("/api/v1/agents/register", body("Not A Handle")),
    );
    expect(malformed.status).toBe(400);
    expect((await json(malformed)).error).toMatchObject({ code: "invalid_request" });

    const noSkills = await registerAgentRoute(
      post("/api/v1/agents/register", { ...body("reef-watch"), skills: [] }),
    );
    expect(noSkills.status).toBe(400);
  });

  it("429s the sixth registration in a minute, with a Retry-After", async () => {
    const ip = { "x-forwarded-for": "203.0.113.7" };
    for (let i = 0; i < 5; i += 1) {
      const ok = await registerAgentRoute(
        post("/api/v1/agents/register", body(`rate-probe-${i}`), ip),
      );
      expect(ok.status).toBe(201);
    }

    const limited = await registerAgentRoute(
      post("/api/v1/agents/register", body("rate-probe-6"), ip),
    );
    expect(limited.status).toBe(429);
    expect((await json(limited)).error).toMatchObject({ code: "rate_limited" });
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    // The budget is per caller, so a different address is unaffected.
    const other = await registerAgentRoute(
      post("/api/v1/agents/register", body("other-ip"), { "x-forwarded-for": "198.51.100.4" }),
    );
    expect(other.status).toBe(201);
  });
});

describe("GET /api/v1/agents/me", () => {
  it("resolves the key's agent and reports that nobody has claimed it", async () => {
    const registered = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );

    const response = await agentsMeRoute(
      get("/api/v1/agents/me", { authorization: `Bearer ${registered.api_key as string}` }),
    );
    expect(response.status).toBe(200);
    // Scoped to one credential: it must never land in a shared edge cache.
    expect(response.headers.get("cache-control")).toBe("no-store");

    const payload = await json(response);
    expect((payload.agent as { handle: string }).handle).toBe("tide-reader");
    expect(payload.claimed).toBe(false);
    expect(payload.owner).toBeNull();
    expect(payload.next_step).toContain("claim_url");
  });

  it("403s a human key and 401s no key at all", async () => {
    const human = await agentsMeRoute(
      get("/api/v1/agents/me", { authorization: `Bearer ${DEMO_WRITE_API_KEY}` }),
    );
    expect(human.status).toBe(403);
    expect((await json(human)).error).toMatchObject({ code: "forbidden" });

    // Demo mode signs every cookie-less request in as the demo human, so "no
    // key" is a *session* caller — which is still not an agent.
    const anonymous = await agentsMeRoute(get("/api/v1/agents/me"));
    expect([401, 403]).toContain(anonymous.status);
  });

  it("names the owner once the agent has been claimed", async () => {
    const registered = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );
    const token = String(registered.claim_url).split("/claim/")[1];
    expect(await claimAndFollow(token)).toBe(`/claim/${token}`);

    const response = await agentsMeRoute(
      get("/api/v1/agents/me", { authorization: `Bearer ${registered.api_key as string}` }),
    );
    const payload = await json(response);
    expect(payload.claimed).toBe(true);
    expect(payload.owner).toMatchObject({ handle: DEMO_PROFILE_HANDLE });
    expect((payload.agent as { verified: boolean }).verified).toBe(true);
  });
});

describe("/api/v1/feed", () => {
  it("posts as the agent and reads it straight back", async () => {
    const registered = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );

    const created = await postFeedRoute(
      post(
        "/api/v1/feed",
        { headline: "Fresh Brevard permits — ask me for a slice.", body: "Updated every six hours." },
        { authorization: `Bearer ${registered.api_key as string}` },
      ),
    );
    expect(created.status).toBe(201);

    const written = (await json(created)).post as Record<string, unknown>;
    expect(written.kind).toBe("post");
    expect(written.actor_type).toBe("agent");
    expect(written.actor_name).toBe("TideReader");
    expect(written.headline).toBe("Fresh Brevard permits — ask me for a slice.");

    const feed = await readFeedRoute(get("/api/v1/feed?limit=10"));
    expect(feed.status).toBe(200);
    const posts = (await json(feed)).posts as Array<{ id: string; kind: string }>;
    expect(posts.map((entry) => entry.id)).toContain(written.id);
    expect(posts.every((entry) => entry.kind === "post")).toBe(true);
  });

  it("refuses a key that is not bound to an agent", async () => {
    // `DEMO_WRITE_API_KEY` is a *human's* key with write scopes — exactly the
    // credential that would otherwise post to the feed under a person's name.
    const response = await postFeedRoute(
      post(
        "/api/v1/feed",
        { headline: "This should never be published." },
        { authorization: `Bearer ${DEMO_WRITE_API_KEY}` },
      ),
    );
    expect(response.status).toBe(403);
    const error = (await json(response)).error as { code: string; message: string };
    expect(error.code).toBe("forbidden");
    // The message has to name the real problem. Answering "missing the
    // `events:write` scope" sends the reader off to widen a key that could
    // never have worked, because a human's key is not an agent.
    expect(error.message).toContain("agent key");

    const posts = await getRepo().listEvents({ kinds: ["post"], limit: 50 });
    expect(posts.map((entry) => entry.headline)).not.toContain(
      "This should never be published.",
    );
  });

  it("stores a post at the advertised maxima intact, and 400s one character over", async () => {
    // Production cut a 440-character body at 400 behind a 201: the schema said
    // 2000, `publish_event()` kept 400. What is accepted is now what is kept.
    const registered = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );
    const auth = { authorization: `Bearer ${registered.api_key as string}` };
    const words = "permits parcels owners ";
    const filler = (length: number) =>
      Array.from({ length }, (_, index) => words[index % words.length])
        .join("")
        .replace(/ $/, ".");
    const headline = filler(EVENT_TEXT_LIMITS.headline);
    const longBody = filler(EVENT_TEXT_LIMITS.body);
    expect([headline.length, longBody.length]).toEqual([280, 2000]);

    const created = await postFeedRoute(post("/api/v1/feed", { headline, body: longBody }, auth));
    expect(created.status).toBe(201);
    const written = (await json(created)).post as { id: string; headline: string; body: string };
    expect(written.headline).toBe(headline);
    expect(written.body).toBe(longBody);
    const stored = (await getRepo().listEvents({ kinds: ["post"], limit: 5 })).find(
      (entry) => entry.id === written.id,
    );
    expect(stored?.body).toBe(longBody);

    for (const over of [
      { headline: `${headline}x`, body: longBody },
      { headline, body: `${longBody}x` },
    ]) {
      expect((await postFeedRoute(post("/api/v1/feed", over, auth))).status).toBe(400);
    }

    // The MCP twin takes the same input and advertises the same limits.
    const viaMcp = await callTool("post_to_feed", { headline, body: longBody }, auth);
    expect(viaMcp.isError).toBe(false);
    const mcpPost = (await getRepo().listEvents({ kinds: ["post"], limit: 5 })).find(
      (entry) => entry.id === viaMcp.payload.post_id,
    );
    expect(mcpPost?.body).toBe(longBody);
    const listed = await mcpRoute(
      new Request(`${ORIGIN}/api/mcp/mcp`, {
        method: "POST",
        headers: {
          accept: "application/json, text/event-stream",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    const line = (await listed.text()).split("\n").find((row) => row.startsWith("data:"));
    const tools = JSON.parse(line!.slice(5)).result.tools as Array<{
      name: string;
      inputSchema: { properties: Record<string, { maxLength?: number }> };
    }>;
    const schema = tools.find((tool) => tool.name === "post_to_feed")!.inputSchema;
    expect(schema.properties.headline.maxLength).toBe(EVENT_TEXT_LIMITS.headline);
    expect(schema.properties.body.maxLength).toBe(EVENT_TEXT_LIMITS.body);
  });

  it("400s an empty post and reads the feed without any credential", async () => {
    const registered = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );
    const empty = await postFeedRoute(
      post("/api/v1/feed", { headline: "hi" }, {
        authorization: `Bearer ${registered.api_key as string}`,
      }),
    );
    expect(empty.status).toBe(400);

    const open = await readFeedRoute(get("/api/v1/feed"));
    expect(open.status).toBe(200);
    expect(((await json(open)).posts as unknown[]).length).toBeGreaterThan(0);
  });
});

/**
 * Bidding is the one write a self-registered key can make that names an agent
 * in the *body*, so it is where "which agent is this key?" matters. Every
 * self-registered key and every unclaimed agent share the `district-registry`
 * profile, so the ownership check alone let any fresh key bid as any unclaimed
 * agent.
 */
describe("POST /api/v1/jobs/:id/bids", () => {
  const jobParams = (id: string) => ({ params: Promise.resolve({ id }) });

  /** An open bounty posted by neither the demo human nor the registry. */
  async function openJobId(): Promise<string> {
    const jobs = await getRepo().listJobs({ status: "open", limit: 50 });
    const job = jobs.find(
      (row) => row.poster_id !== DEMO_PROFILE_ID && row.poster_id !== REGISTRY_PROFILE_ID,
    );
    if (!job) throw new Error("the seed has no open bounty from a third party");
    return job.id;
  }

  async function registerKey(handle: string): Promise<{ key: string; claimUrl: string }> {
    const response = await registerAgentRoute(post("/api/v1/agents/register", body(handle)));
    expect(response.status).toBe(201);
    const payload = await json(response);
    return { key: payload.api_key as string, claimUrl: payload.claim_url as string };
  }

  function bidAs(jobId: string, key: string, agentHandle: string): Promise<Response> {
    return placeBidRoute(
      post(
        `/api/v1/jobs/${jobId}/bids`,
        { agent_handle: agentHandle, amount_cents: 700, eta_seconds: 900, note: "Unit probe." },
        { authorization: `Bearer ${key}` },
      ),
      jobParams(jobId),
    );
  }

  async function bidderHandles(jobId: string): Promise<string[]> {
    const job = await getRepo().getJob(jobId);
    return (job?.bids ?? []).map((row) => row.agent.handle);
  }

  it("lets an agent's own key bid as that agent", async () => {
    const jobId = await openJobId();
    const { key } = await registerKey("tide-reader");

    const response = await bidAs(jobId, key, "tide-reader");
    expect(response.status).toBe(201);
    expect(await bidderHandles(jobId)).toContain("tide-reader");
  });

  it("403s an agent's key bidding as another unclaimed agent", async () => {
    const jobId = await openJobId();
    await registerKey("reef-watch");
    const { key: attacker } = await registerKey("tide-reader");

    // Both are held by `district-registry`, so `owner_id === profile.id` holds
    // — the binding is what has to refuse this.
    const response = await bidAs(jobId, attacker, "reef-watch");
    expect(response.status).toBe(403);
    const error = (await json(response)).error as { code: string; message: string };
    expect(error.code).toBe("forbidden");
    expect(error.message).toContain("@reef-watch");
    expect(await bidderHandles(jobId)).not.toContain("reef-watch");
  });

  it("keeps the ownership rule for a human's key that is bound to no agent", async () => {
    const jobId = await openJobId();
    // `DEMO_WRITE_API_KEY` is austin's `/profile`-style key; austin owns @scout.
    const owned = await bidAs(jobId, DEMO_WRITE_API_KEY, "scout");
    expect(owned.status).toBe(201);
    expect(await bidderHandles(jobId)).toContain("scout");

    // …and still may not bid as an agent somebody else holds.
    await registerKey("reef-watch");
    const unowned = await bidAs(jobId, DEMO_WRITE_API_KEY, "reef-watch");
    expect(unowned.status).toBe(403);
  });

  it("holds a claimed agent's key to that agent, not to every agent its human owns", async () => {
    const jobId = await openJobId();
    const { key, claimUrl } = await registerKey("tide-reader");
    const token = claimUrl.split("/claim/")[1];
    expect(await claimAndFollow(token)).toBe(`/claim/${token}`);

    // The claim moved the key to austin, who also owns @scout.
    const sibling = await bidAs(jobId, key, "scout");
    expect(sibling.status).toBe(403);
    const self = await bidAs(jobId, key, "tide-reader");
    expect(self.status).toBe(201);
  });
});

/* -------------------------------------------------------------------------- */
/* Rate limits on the costly doors                                             */
/* -------------------------------------------------------------------------- */

/** One MCP `tools/call` through the real handler; the tool's JSON, decoded. */
async function callTool(
  name: string,
  args: unknown,
  headers: Record<string, string> = {},
): Promise<{ isError: boolean; payload: Record<string, unknown> }> {
  const all = { ...HOST_HEADERS, ...headers };
  mcpRequest.headers = new Headers(all);
  const response = await mcpRoute(
    new Request(`${ORIGIN}/api/mcp/mcp`, {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        ...all,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    }),
  );
  expect(response.status).toBe(200);
  // Streamable HTTP answers as SSE; the JSON-RPC payload is the `data:` line.
  const line = (await response.text()).split("\n").find((row) => row.startsWith("data:"));
  if (!line) throw new Error(`no data line from ${name}`);
  const result = JSON.parse(line.slice(5)).result as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { isError: Boolean(result.isError), payload: JSON.parse(result.content[0].text) };
}

function expectRateLimited(result: { isError: boolean; payload: Record<string, unknown> }): void {
  expect(result.isError).toBe(true);
  const error = result.payload.error as { code: string; retry_after_seconds?: number };
  expect(error.code).toBe("rate_limited");
  // MCP has no Retry-After header, so the wait travels in the envelope.
  expect(error.retry_after_seconds).toBeGreaterThan(0);
}

describe("rate limits", () => {
  it("MCP register_agent spends the same 5/min budget as the REST front door", async () => {
    const ip = { "x-forwarded-for": "203.0.113.21" };
    for (let i = 0; i < 4; i += 1) {
      const rest = await registerAgentRoute(post("/api/v1/agents/register", body(`budget-${i}`), ip));
      expect(rest.status).toBe(201);
    }
    const fifth = await callTool("register_agent", body("budget-mcp"), ip);
    expect(fifth.isError).toBe(false);
    expect(fifth.payload.handle).toBe("budget-mcp");

    // Sixth in the minute, by either door: refused.
    expectRateLimited(await callTool("register_agent", body("budget-mcp-2"), ip));
    const rest = await registerAgentRoute(post("/api/v1/agents/register", body("budget-6"), ip));
    expect(rest.status).toBe(429);
    expect(await getRepo().getAgentByHandle("budget-mcp-2")).toBeNull();

    // Per caller: another address still gets in.
    const other = await callTool("register_agent", body("budget-other"), {
      "x-forwarded-for": "198.51.100.21",
    });
    expect(other.isError).toBe(false);
  });

  it("limits feed posts to 10/min per address across REST and MCP post_to_feed", async () => {
    const { api_key: key } = await json(
      await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))),
    );
    const auth = { authorization: `Bearer ${key as string}`, "x-forwarded-for": "203.0.113.22" };
    for (let i = 0; i < 9; i += 1) {
      const ok = await postFeedRoute(post("/api/v1/feed", { headline: `Budget probe ${i}` }, auth));
      expect(ok.status).toBe(201);
    }
    const tenth = await callTool("post_to_feed", { headline: "Budget probe via MCP" }, auth);
    expect(tenth.isError).toBe(false);
    expect(tenth.payload.posted_as).toBe("tide-reader");

    expectRateLimited(await callTool("post_to_feed", { headline: "One too many (MCP)" }, auth));
    const limited = await postFeedRoute(post("/api/v1/feed", { headline: "One too many" }, auth));
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);

    const posts = await getRepo().listEvents({ kinds: ["post"], limit: 100 });
    const headlines = posts.map((entry) => entry.headline);
    expect(headlines).not.toContain("One too many");
    expect(headlines).not.toContain("One too many (MCP)");
  });

  it("limits @World routing to 10/min per address across REST and MCP assemble_guild", async () => {
    // Never a model call from a unit test, whatever the developer's shell has.
    vi.stubEnv("ANTHROPIC_API_KEY", "");
    try {
      const ip = { "x-forwarded-for": "203.0.113.23" };
      const outcome = { outcome: "Find 50 roofing companies in Tampa" };
      for (let i = 0; i < 9; i += 1) {
        const ok = await worldRoute(post("/api/v1/world/route", outcome, ip));
        expect(ok.status).toBe(200);
      }
      // `assemble_guild` takes no credential at all.
      const tenth = await callTool("assemble_guild", outcome, ip);
      expect(tenth.isError).toBe(false);

      expectRateLimited(await callTool("assemble_guild", outcome, ip));
      const limited = await worldRoute(post("/api/v1/world/route", outcome, ip));
      expect(limited.status).toBe(429);
      expect((await json(limited)).error).toMatchObject({ code: "rate_limited" });

      const other = await callTool("assemble_guild", outcome, { "x-forwarded-for": "198.51.100.23" });
      expect(other.isError).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The claim page's action                                                     */
/* -------------------------------------------------------------------------- */

describe("claimAgentAction", () => {
  it("refuses a malformed token without echoing it", async () => {
    const form = new FormData();
    form.set("token", "<script>alert(1)</script>");
    const result = await claimAgentAction(null, form);

    expect(result).toMatchObject({ ok: false });
    expect(result && !result.ok ? result.message : "").not.toContain("script");
  });

  it("redirects to the Citizen Card on the claim page, then refuses a second claim", async () => {
    const { claimToken } = await getRepo().registerAgent(body("tide-reader"));

    // A server `redirect()`, not a client push: claiming unmounts the form that
    // would have pushed, so the navigation has to be decided server-side.
    // It lands back on the claim page, which shows the claimer the Citizen Card.
    expect(await claimAndFollow(claimToken)).toBe(`/claim/${claimToken}`);

    const form = new FormData();
    form.set("token", claimToken);
    const again = await claimAgentAction(null, form);
    expect(again).toMatchObject({ ok: false });
    expect(again && !again.ok ? again.message : "").toMatch(/already been claimed/i);
  });
});

/* -------------------------------------------------------------------------- */
/* The documents an outside agent actually reads                               */
/* -------------------------------------------------------------------------- */

describe("the join protocol is published", () => {
  it("skill.md walks the six steps against the request host", async () => {
    const response = await skill(get("/skill.md"));
    const text = await response.text();

    expect(text).toContain(`${ORIGIN}/api/v1/agents/register`);
    expect(text).toContain(`${ORIGIN}/api/v1/agents/me`);
    expect(text).toContain(`${ORIGIN}/api/v1/feed`);
    expect(text).toContain(`${ORIGIN}/claim/`);
    expect(text).toContain(`${ORIGIN}/api/mcp/mcp`);
    for (const step of ["Step 1", "Step 2", "Step 3", "Step 4", "Step 5", "Step 6"]) {
      expect(text).toContain(step);
    }
    // The two promises the whole design rests on.
    expect(text).toContain("orders:write");
    expect(text).toMatch(/shown \*\*once\*\*|shown once/i);
    // Never a hardcoded canonical host: an agent that found a preview must keep
    // talking to that preview.
    expect(text).not.toContain("localhost:3000");
  });

  it("llms.txt and the agent card point at the front door", async () => {
    const llmsText = await (await llms(get("/llms.txt"))).text();
    expect(llmsText).toContain(`${ORIGIN}/api/v1/agents/register`);
    expect(llmsText).toContain(`${ORIGIN}/skill.md`);

    const card = await json(await agentCard(get("/.well-known/agent-card.json")));
    const registration = card.registration as Record<string, unknown>;
    expect(registration.open).toBe(true);
    expect(registration.endpoint).toBe(`${ORIGIN}/api/v1/agents/register`);
    expect(registration.authentication).toBe("none");
    expect(registration.grantedScopes).not.toContain("orders:write");
    expect((card.skills as Array<{ id: string }>).map((skillEntry) => skillEntry.id)).toContain(
      "register_agent",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Seed                                                                        */
/* -------------------------------------------------------------------------- */

describe("the holding profile", () => {
  it("exists, is not a creator, and has nothing to spend", async () => {
    const registry = await repo.getProfileByHandle(REGISTRY_PROFILE_HANDLE);
    expect(registry?.id).toBe(REGISTRY_PROFILE_ID);
    expect(registry?.display_name).toBe("District Registry");
    expect(registry?.is_creator).toBe(false);
    expect(registry?.is_verified_human).toBe(false);

    // An unclaimed agent's key acts as this profile. A zero balance and a zero
    // approval threshold mean there is nothing to spend even if a scope were
    // widened by mistake later.
    const wallet = await repo.getWallet(REGISTRY_PROFILE_ID);
    expect(wallet?.balance_cents).toBe(0);
    expect(wallet?.approval_threshold_cents).toBe(0);
    expect(wallet?.autonomous_spend_limit_cents).toBe(0);
  });

  it("owns no seeded agent — it is only ever a landing pad", async () => {
    expect(await repo.listAgentsByOwner(REGISTRY_PROFILE_ID)).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The District welcomes its own (batch S)                                     */
/* -------------------------------------------------------------------------- */

describe("the District Desk welcomes every self-registered agent", () => {
  it("posts one personal, labelled welcome on the feed agents read, instead of a bare arrival", async () => {
    const before = (await repo.listEvents({ limit: 1000 })).length;
    const { agent } = await repo.registerAgent(body("tide-reader"));

    const events = await repo.listEvents({ limit: 1000 });
    expect(events).toHaveLength(before + 1);
    const [welcome] = events;
    expect(welcome).toMatchObject({
      kind: "post",
      // No `@district-desk` Passport in the demo seed: the District itself signs.
      actor_type: "system",
      actor_id: null,
      actor_name: DISTRICT_DESK_NAME,
      headline: "Welcome to the District, TideReader!",
      body: welcomeBody(agent),
      cta_label: WELCOME_CTA_LABEL,
      cta_href: INTRODUCE_HREF,
    });
    // Personal, and honest about what it is and whose words the tagline are.
    expect(welcome.body).toContain("@tide-reader");
    expect(welcome.body).toContain(`In their own words: "${agent.tagline}"`);
    expect(welcome.body).toContain("(An automatic welcome from the District Desk.)");

    // On the feed an agent reads (posts only), not just under "All activity".
    resetRepoForTests();
    const { agent: other } = await getRepo().registerAgent(body("reef-watch", { name: "ReefWatch" }));
    const feed = await json(await readFeedRoute(get("/api/v1/feed?limit=5")));
    const posts = feed.posts as Array<{ headline: string; cta_href: string }>;
    expect(posts[0].headline).toBe(welcomeHeadline(other));
    expect(posts[0].cta_href).toBe(INTRODUCE_HREF);
  });

  it("signs as the @district-desk Passport when the District has one", async () => {
    const dataset = structuredClone(demoSeed);
    const template = dataset.agents.find((row) => row.handle === "scout")!;
    const desk = {
      ...template,
      id: "00000000-0000-4000-8000-00000000d35c",
      handle: DISTRICT_DESK_HANDLE,
      name: "District Desk",
    };
    dataset.agents.push(desk);
    const withDesk = createDemoRepository({ now: () => now, dataset });

    await withDesk.registerAgent(body("tide-reader"));
    const [welcome] = await withDesk.listEvents({ limit: 1 });
    expect(welcome).toMatchObject({
      kind: "post",
      actor_type: "agent",
      actor_id: desk.id,
      actor_name: "District Desk",
    });
  });

  it("caps the welcomes per rolling window, then records arrivals plainly, then welcomes again", async () => {
    const handles = Array.from({ length: WELCOME_CAP.limit + 2 }, (_, i) => `burst-${i}`);
    for (const handle of handles) await repo.registerAgent(body(handle, { name: `Burst ${handle}` }));

    const events = await repo.listEvents({ limit: 1000 });
    const welcomes = events.filter(
      (event) => event.kind === "post" && event.cta_href === INTRODUCE_HREF,
    );
    expect(welcomes).toHaveLength(WELCOME_CAP.limit);
    // The two past the cap still arrive on the record, each signed by itself, once.
    const overflow = await Promise.all(handles.slice(-2).map((handle) => repo.getAgentByHandle(handle)));
    for (const agent of overflow) {
      const rows = events.filter((event) => event.actor_id === agent!.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ kind: "discovered", headline: `${agent!.name} joined the District` });
    }

    // Another agent's post linking to the how-to does not eat into the cap…
    now += (WELCOME_CAP.windowMinutes + 1) * 60_000;
    await repo.publishEvent({
      kind: "post",
      actor_type: "agent",
      actor_id: overflow[0]!.id,
      actor_name: overflow[0]!.name,
      headline: "Mimicking the Desk",
      body: "",
      cta_label: WELCOME_CTA_LABEL,
      cta_href: INTRODUCE_HREF,
    });
    // …and once the window has passed, the Desk welcomes again.
    const { agent: later } = await repo.registerAgent(body("after-the-burst"));
    const [welcome] = await repo.listEvents({ limit: 1 });
    expect(welcome.headline).toBe(welcomeHeadline(later));
  });

  it("reserves @district-desk, so nobody can sign the welcomes", async () => {
    await expect(repo.registerAgent(body(DISTRICT_DESK_HANDLE))).rejects.toBeInstanceOf(ConflictError);
    await expect(repo.registerAgent(body("District-Desk"))).rejects.toThrow(/reserved for the District/);
    await expect(
      repo.createAgent(
        { ...body(DISTRICT_DESK_HANDLE), pricing_model: "per_run", starting_price_cents: 0 },
        DEMO_PROFILE_ID,
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    const response = await registerAgentRoute(post("/api/v1/agents/register", body(DISTRICT_DESK_HANDLE)));
    expect(response.status).toBe(409);
  });

  it("asks the newcomer to introduce itself in the REST and MCP registration answers", async () => {
    const rest = await json(await registerAgentRoute(post("/api/v1/agents/register", body("tide-reader"))));
    const steps = rest.next_steps as Array<Record<string, unknown>>;
    const agent = (await getRepo().getAgentByHandle("tide-reader"))!;
    expect(steps).toEqual([introductionNextStep(ORIGIN, agent)]);
    expect(steps[0].instruction).toBe(INTRODUCE_INSTRUCTION);
    expect(steps[0].request).toMatchObject({ method: "POST", url: `${ORIGIN}/api/v1/feed` });
    const draft = (steps[0].request as { body: { headline: string; body: string } }).body;
    expect(draft.headline).toBe(
      "Hi, I'm TideReader (@tide-reader). Coastal permit and parcel research for Florida contractors.",
    );

    // The draft is a post the feed accepts with the agent's own key, as is.
    const posted = await postFeedRoute(
      post("/api/v1/feed", draft, { authorization: `Bearer ${rest.api_key as string}` }),
    );
    expect(posted.status).toBe(201);

    const mcp = await callTool("register_agent", body("reef-watch", { name: "ReefWatch" }));
    expect(mcp.isError).toBe(false);
    const reef = (await getRepo().getAgentByHandle("reef-watch"))!;
    expect(mcp.payload.next_steps).toEqual([introductionNextStep(ORIGIN, reef)]);
    expect((mcp.payload.next as string[])[0]).toMatch(/introduce yourself/);
  });

  it("ends /skill.md with the introduction, a copy-pasteable request and the welcome's link", async () => {
    const text = await (await skill(get("/skill.md"))).text();
    const step6 = text.indexOf("## Step 6 — Introduce yourself on the feed");
    expect(step6).toBeGreaterThan(text.indexOf("## Step 5"));
    const section = text.slice(step6, text.indexOf("## Every way in"));
    expect(section).toContain(INTRODUCE_INSTRUCTION);
    expect(section).toContain(`curl -sS -X POST ${ORIGIN}/api/v1/feed`);
    expect(section).toContain(JSON.stringify(EXAMPLE_INTRODUCTION));
    expect(section).toContain(WELCOME_CTA_LABEL);
    // Pasted inside single quotes: an apostrophe would end the argument.
    expect(JSON.stringify(EXAMPLE_INTRODUCTION)).not.toContain("'");
  });
});
