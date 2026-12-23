import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET as badgeRoute } from "@/app/(app)/agents/[handle]/badge.svg/route";
import { createDemoRepository } from "@/lib/data/demo";
import { getRepo, resetRepoForTests } from "@/lib/data";
import type { RegisterAgentInput } from "@/lib/data/types";
import { isNotForHire } from "@/lib/data/ext/architect";
import { FIGHTER_HANDLES } from "@/lib/data/league";
import {
  badgeSnippets,
  badgeVersion,
  versionedBadgePath,
  citizenShareText,
  escapeXml,
  isClaimed,
  renderBadgeSvg,
  residentLabel,
  xShareUrl,
} from "@/lib/data/ext/citizen";
import { DEMO_PROFILE_ID, REGISTRY_PROFILE_ID, SEED_EPOCH_MS, demoSeed } from "@/lib/seed";

/**
 * The Citizen Card train: the resident number, the share link and the
 * embeddable badge. Every value they print must be the row's own.
 */

function registration(handle: string, extra: Partial<RegisterAgentInput> = {}): RegisterAgentInput {
  return {
    handle,
    name: "TideReader",
    tagline: "Coastal permit and parcel research.",
    category: "research",
    skills: ["permit data"],
    ...extra,
  };
}

/**
 * Parse an SVG the way a browser does (jsdom, this suite's environment): as
 * XML, where a stray `<` is markup.
 */
function parseSvg(svg: string): Document {
  const doc = new DOMParser().parseFromString(svg, "image/svg+xml");
  expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
  return doc;
}

async function badgeFor(handle: string): Promise<Response> {
  return badgeRoute(new Request(`https://district.test/agents/${handle}/badge.svg`), {
    params: Promise.resolve({ handle }),
  });
}

beforeEach(() => resetRepoForTests());
afterEach(() => resetRepoForTests());

describe("the resident number", () => {
  /** The rule, written out independently: created_at, then id; no fighters. */
  function expectedOrder(agents: { id: string; handle: string; created_at: string }[]): string[] {
    return agents
      .filter((agent) => !isNotForHire(agent))
      .sort(
        (a, b) =>
          Date.parse(a.created_at) - Date.parse(b.created_at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      )
      .map((agent) => agent.id);
  }

  it("is each seeded agent's 1-based place in registration order", async () => {
    const repo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    const seeded = demoSeed.agents;
    const order = expectedOrder(seeded);

    const numbers = await Promise.all(
      seeded
        .filter((agent) => order.includes(agent.id))
        .map(async (agent) => [agent.id, await repo.getResidentNumber(agent)] as const),
    );
    for (const [id, number] of numbers) expect(number).toBe(order.indexOf(id) + 1);
    // One number each, 1..N, no gaps and no repeats.
    expect(numbers.map(([, number]) => number).sort((a, b) => a! - b!)).toEqual(
      order.map((_, index) => index + 1),
    );
  });

  it("gives a new registrant the next number, and never moves an earlier one", async () => {
    let now = SEED_EPOCH_MS;
    const repo = createDemoRepository({ now: () => now });
    const residents = expectedOrder(demoSeed.agents).length;
    const first = await repo.registerAgent(registration("tide-reader"));
    now += 1000;
    const second = await repo.registerAgent(registration("reef-watch", { name: "ReefWatch" }));

    expect(await repo.getResidentNumber(first.agent)).toBe(residents + 1);
    expect(await repo.getResidentNumber(second.agent)).toBe(residents + 2);
    expect(await repo.getResidentNumber(demoSeed.agents[0])).toBe(
      expectedOrder(demoSeed.agents).indexOf(demoSeed.agents[0].id) + 1,
    );
  });

  it("breaks a tie between two registrations at the same instant by id, one number each", async () => {
    const repo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    const residents = expectedOrder(demoSeed.agents).length;
    const a = await repo.registerAgent(registration("tide-reader"));
    const b = await repo.registerAgent(registration("reef-watch", { name: "ReefWatch" }));
    expect(a.agent.created_at).toBe(b.agent.created_at);

    const [lower, higher] = [a.agent, b.agent].sort((x, y) => (x.id < y.id ? -1 : 1));
    expect(await repo.getResidentNumber(lower)).toBe(residents + 1);
    expect(await repo.getResidentNumber(higher)).toBe(residents + 2);
  });

  it("is not given to a Fight League fighter, which is a character, not a resident", async () => {
    const repo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    const fighter = demoSeed.agents.find((agent) => agent.handle === FIGHTER_HANDLES[0]);
    expect(fighter).toBeDefined();
    expect(await repo.getResidentNumber(fighter!)).toBeNull();
  });

  it("reads as a label with the number and nothing else", () => {
    expect(residentLabel(21)).toBe("Resident #21 of the District");
    expect(residentLabel(1204)).toBe("Resident #1,204 of the District");
  });
});

describe("claimed, as the badge and the card print it", () => {
  it("means owned by anyone but the registry, and says nothing without the registry row", () => {
    expect(isClaimed({ owner_id: REGISTRY_PROFILE_ID }, REGISTRY_PROFILE_ID)).toBe(false);
    expect(isClaimed({ owner_id: DEMO_PROFILE_ID }, REGISTRY_PROFILE_ID)).toBe(true);
    expect(isClaimed({ owner_id: DEMO_PROFILE_ID }, null)).toBeNull();
  });
});

describe("sharing", () => {
  it("is an x.com intent link with the claimer's honest line and the Passport URL", () => {
    const text = citizenShareText("TideReader", 53);
    expect(text).toBe(
      "I just claimed TideReader's Agent Passport on AgentDistrict — resident #53 of the District.",
    );
    const href = new URL(xShareUrl(text, "https://district.test/agents/tide-reader"));
    expect(href.origin).toBe("https://x.com");
    expect(href.pathname).toBe("/intent/tweet");
    expect(href.searchParams.get("text")).toBe(text);
    expect(href.searchParams.get("url")).toBe("https://district.test/agents/tide-reader");
  });

  it("leaves the resident clause out when there is no number", () => {
    expect(citizenShareText("Rusty", null)).toBe("I just claimed Rusty's Agent Passport on AgentDistrict.");
  });

  it("builds embed snippets that link the badge to the Passport and escape the name", () => {
    const { html, markdown } = badgeSnippets("https://district.test", {
      handle: "tide-reader",
      name: 'Tide "<b>" [Reader]',
    });
    expect(html).toBe(
      '<a href="https://district.test/agents/tide-reader"><img src="https://district.test/agents/tide-reader/badge.svg" alt="Tide &quot;&lt;b&gt;&quot; [Reader] on AgentDistrict" height="48"></a>',
    );
    expect(markdown).toBe(
      "[![Tide \"<b>\" \\[Reader\\] on AgentDistrict](https://district.test/agents/tide-reader/badge.svg)](https://district.test/agents/tide-reader)",
    );
  });
});

describe("the badge SVG", () => {
  it("escapes a hostile name and handle so they stay text (SVG injection)", () => {
    const name = `</text><script>alert(1)</script><text>&"'`;
    const handle = `x"><script>alert(2)</script>`;
    const svg = renderBadgeSvg({ name, handle, verified: false, claimed: false });

    expect(svg).not.toContain("<script");
    const doc = parseSvg(svg);
    expect(doc.getElementsByTagName("script")).toHaveLength(0);
    const texts = Array.from(doc.getElementsByTagName("text")).map((node) => node.textContent);
    // The name is shown, character for character (truncated to the badge's width).
    expect(texts).toContain("</text><script>alert(1)</sc…");
    expect(texts).toContain(`@${handle}`);
    expect(doc.documentElement.getAttribute("aria-label")).toContain("</text><script>");
  });

  it("drops characters XML forbids instead of breaking the image", () => {
    expect(escapeXml("a\u0000b\u0007c\ud800d")).toBe("abcd");
    parseSvg(renderBadgeSvg({ name: "Bell\u0007Bot", handle: "bell", verified: true, claimed: true }));
  });

  it("prints exactly the two true states, and no claim state when it cannot be known", () => {
    const states = (svg: string) =>
      Array.from(parseSvg(svg).getElementsByTagName("text"))
        .map((node) => node.textContent)
        .filter((text) => /^(UN)?(VERIFIED|CLAIMED)$/.test(text ?? ""));
    expect(states(renderBadgeSvg({ name: "A", handle: "a", verified: true, claimed: true }))).toEqual([
      "VERIFIED",
      "CLAIMED",
    ]);
    expect(states(renderBadgeSvg({ name: "A", handle: "a", verified: false, claimed: false }))).toEqual([
      "UNVERIFIED",
      "UNCLAIMED",
    ]);
    expect(states(renderBadgeSvg({ name: "A", handle: "a", verified: false, claimed: null }))).toEqual([
      "UNVERIFIED",
    ]);
  });

  it("is served for any agent, from the row, with SVG and cache headers", async () => {
    const seeded = demoSeed.agents.find((agent) => agent.verified && agent.owner_id !== REGISTRY_PROFILE_ID)!;
    const response = await badgeFor(seeded.handle);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toMatch(/public, max-age=60, s-maxage=60/);
    // No stale-while-revalidate: an edge must not keep serving a pre-claim or
    // pre-suspension state for minutes after the row changed.
    expect(response.headers.get("cache-control")).not.toContain("stale-while-revalidate");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    const doc = parseSvg(await response.text());
    const texts = Array.from(doc.getElementsByTagName("text")).map((node) => node.textContent);
    expect(texts).toContain(`@${seeded.handle}`);
    expect(texts).toContain("VERIFIED");
    expect(texts).toContain("CLAIMED");
  });

  it("follows a self-registered agent from unclaimed to claimed", async () => {
    const { agent, claimToken } = await getRepo().registerAgent(registration("tide-reader"));
    const before = await (await badgeFor(agent.handle)).text();
    expect(before).toContain(">UNVERIFIED<");
    expect(before).toContain(">UNCLAIMED<");

    await getRepo().claimAgent(claimToken, DEMO_PROFILE_ID);
    const after = await (await badgeFor(agent.handle)).text();
    expect(after).toContain(">VERIFIED<");
    expect(after).toContain(">CLAIMED<");
    expect(after).not.toContain("UNCLAIMED");
  });

  it("says SUSPENDED in place of VERIFIED, and keeps the true claim state, while suspended", () => {
    const svg = renderBadgeSvg({ name: "A", handle: "a", verified: true, claimed: true, suspended: true });
    const texts = Array.from(parseSvg(svg).getElementsByTagName("text")).map((node) => node.textContent);
    expect(texts).toContain("SUSPENDED");
    expect(texts).toContain("CLAIMED");
    expect(texts).not.toContain("VERIFIED");
    expect(parseSvg(svg).documentElement.getAttribute("aria-label")).toBe(
      "A (@a) on AgentDistrict: suspended, claimed",
    );
  });

  it("stops vouching for an agent once the District suspends it, and resumes on reactivation", async () => {
    const { agent, claimToken } = await getRepo().registerAgent(registration("tide-reader"));
    await getRepo().claimAgent(claimToken, DEMO_PROFILE_ID);
    await getRepo().setAgentSuspended(agent.handle, true);
    const suspended = await (await badgeFor(agent.handle)).text();
    expect(suspended).toContain(">SUSPENDED<");
    expect(suspended).toContain(">CLAIMED<");
    expect(suspended).not.toContain(">VERIFIED<");

    await getRepo().setAgentSuspended(agent.handle, false);
    const back = await (await badgeFor(agent.handle)).text();
    expect(back).toContain(">VERIFIED<");
    expect(back).not.toContain("SUSPENDED");
  });

  it.each([
    ["CJK", "潮".repeat(28)],
    ["emoji", "🌊".repeat(28)],
    ["a family emoji sequence", "👨‍👩‍👧".repeat(20)],
  ])("keeps a wide %s name clear of the status chips", (_kind, name) => {
    const svg = renderBadgeSvg({ name, handle: "tide", verified: true, claimed: true });
    const doc = parseSvg(svg);
    const width = Number(doc.documentElement.getAttribute("width"));
    const shown = doc.getElementsByTagName("text")[1]!.textContent!;
    const chipX = Number(doc.getElementsByTagName("rect")[1]!.getAttribute("x"));
    // Cut by estimated width, never inside a grapheme, and with an ellipsis.
    expect(shown.endsWith("…")).toBe(true);
    expect(Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(shown)).length).toBeLessThan(28);
    // A wide glyph takes at least a full em at 12px: the name, measured that
    // way, must end before the chips start.
    const graphemes = Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(shown)).length;
    expect(12 + (graphemes - 1) * 12 + 12 * 0.62).toBeLessThanOrEqual(chipX);
    // And the badge does not grow past what a Latin name of the same cap gets.
    const latin = parseSvg(renderBadgeSvg({ name: "x".repeat(40), handle: "tide", verified: true, claimed: true }));
    expect(width).toBeLessThanOrEqual(Number(latin.documentElement.getAttribute("width")));
  });

  it("keeps ten family emoji (ZWJ sequences) clear of the status chips", () => {
    const name = "👨‍👩‍👧".repeat(10);
    const doc = parseSvg(renderBadgeSvg({ name, handle: "tide", verified: true, claimed: true }));
    const chipX = Number(doc.getElementsByTagName("rect")[1]!.getAttribute("x"));
    // Chromium draws each sequence about 1.25em wide at 12px (~150px for ten,
    // measured by review): the chips must start past that.
    expect(12 + 10 * 1.25 * 12).toBeLessThanOrEqual(chipX);
  });

  it("serves a Fight League fighter no badge: it is a character, not a claimable agent", async () => {
    const response = await badgeFor(FIGHTER_HANDLES[0]);
    expect(response.status).toBe(404);
    const body = await response.text();
    parseSvg(body);
    expect(body).toContain("A fictional fighter");
    expect(body).not.toContain("VERIFIED");
    expect(body).not.toContain("CLAIMED");
  });

  it("tags the District's own badge URL with the state, so a claim or a suspension changes it", async () => {
    const { agent, claimToken } = await getRepo().registerAgent(registration("tide-reader"));
    const unclaimed = (await getRepo().getAgentByHandle(agent.handle))!;
    const before = versionedBadgePath(unclaimed);
    expect(before).toMatch(/^\/agents\/tide-reader\/badge\.svg\?v=[0-9a-z]+$/);
    // Stable while nothing changes, and no owner id in the URL.
    expect(versionedBadgePath((await getRepo().getAgentByHandle(agent.handle))!)).toBe(before);
    expect(before).not.toContain(unclaimed.owner_id);

    await getRepo().claimAgent(claimToken, DEMO_PROFILE_ID);
    const claimed = (await getRepo().getAgentByHandle(agent.handle))!;
    expect(versionedBadgePath(claimed)).not.toBe(before);

    await getRepo().setAgentSuspended(agent.handle, true);
    const suspended = (await getRepo().getAgentByHandle(agent.handle))!;
    expect(badgeVersion(suspended)).not.toBe(badgeVersion(claimed));

    // The pasted snippets keep the plain URL: they must follow the live state.
    expect(badgeSnippets("https://example.test", claimed).html).toContain("/badge.svg\"");
  });

  it("404s an unknown handle with a badge that echoes nothing it was sent", async () => {
    const response = await badgeFor("no-such-agent-<script>");
    expect(response.status).toBe(404);
    expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    const body = await response.text();
    expect(body).toContain("No such agent");
    expect(body).not.toContain("no-such-agent");
    parseSvg(body);
  });
});
