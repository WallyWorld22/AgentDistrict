// @vitest-environment node
import { createServer, type Server } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestHeaders = vi.hoisted(() => ({ current: new Headers({ "x-forwarded-for": "203.0.113.9" }) }));
vi.mock("next/headers", () => ({ headers: async () => requestHeaders.current }));

import { validateCardAction } from "@/app/(app)/validate/actions";
import { RATE_BUDGETS, resetRateLimitsForTests } from "@/app/api/_lib/rate-limit";
import { createDemoRepository } from "@/lib/data/demo";
import { buildAgentCard } from "@/lib/data/ext/agents";
import { agentProvenance } from "@/lib/data/ext/machine";
import type { Agent } from "@/lib/data/types";
import { FIGHTER_HANDLES } from "@/lib/data/league";
import { SEED_EPOCH_MS } from "@/lib/seed";
import { findResident, validateAgentCard, validatorUserAgent } from "@/lib/validate";
import { checkAgentCard, clip } from "@/lib/validate/check-card";
import {
  CardFetchError,
  fetchAgentCard,
  guardedLookup,
  httpsTransport,
  type Hop,
  type Transport,
} from "@/lib/validate/fetch-card";
import { fixtureTransport } from "@/lib/validate/fixtures";
import {
  TargetRefused,
  WELL_KNOWN_CARD_PATH,
  isForbiddenAddress,
  parseTarget,
} from "@/lib/validate/guard";

/**
 * `/validate` fetches a URL a stranger typed. These tests attack the guard
 * (revert-check: drop any range from `BLOCKED_V4`/`BLOCKED_V6`, the IP-literal
 * or local-name refusal, the redirect re-check, the `lookup:` hook on the
 * https request, the byte cap or the deadline, and a named case here fails),
 * then check the card rules, the resident match and the rate limit.
 */

/* -------------------------------------------------------------------------- */
/* The URL guard                                                               */
/* -------------------------------------------------------------------------- */

const HOSTILE_INPUTS: Array<[string, string]> = [
  ["plain http", "http://example.com/.well-known/agent-card.json"],
  ["file scheme", "file:///etc/passwd"],
  ["javascript scheme", "javascript:alert(1)"],
  ["data scheme", "data:application/json,{}"],
  ["ftp scheme", "ftp://example.com/card.json"],
  ["gopher scheme", "gopher://example.com/_card.json"],
  ["loopback literal", "https://127.0.0.1/.well-known/agent-card.json"],
  ["loopback, short form", "https://127.1/"],
  ["loopback, decimal", "https://2130706433/"],
  ["loopback, hex", "https://0x7f.0.0.1/"],
  ["loopback, octal", "https://0177.0.0.1/"],
  ["metadata service literal", "https://169.254.169.254/latest/meta-data.json"],
  ["private 10/8 literal", "https://10.0.0.5/card.json"],
  ["private 192.168 literal", "https://192.168.1.1/"],
  ["public IP literal", "https://8.8.8.8/card.json"],
  ["IPv6 loopback", "https://[::1]/"],
  ["IPv4-mapped IPv6", "https://[::ffff:127.0.0.1]/"],
  ["IPv6 link-local", "https://[fe80::1]/card.json"],
  ["localhost", "https://localhost/.well-known/agent-card.json"],
  ["localhost with trailing dot", "https://localhost./"],
  ["*.localhost", "https://api.localhost/"],
  ["GCP metadata name", "https://metadata.google.internal/computeMetadata/v1.json"],
  ["*.local", "https://printer.local/"],
  ["single-label name", "https://intranet/"],
  ["bare single label", "metadata"],
  ["credentials", "https://user:pass@example.com/"],
  ["non-default port", "https://example.com:8443/"],
  ["bare host with port", "example.com:22"],
  ["path that is not a card", "https://example.com/admin"],
  ["query on the root", "https://example.com/?next=http://10.0.0.1"],
  ["html path", "https://example.com/index.html"],
  ["whitespace", "https://exa mple.com/"],
  ["control character", "https://example.com/\u0000.json"],
  ["empty", "   "],
  ["too long", `https://example.com/${"a".repeat(2100)}.json`],
];

describe("parseTarget", () => {
  it.each(HOSTILE_INPUTS)("refuses %s", (_label, input) => {
    expect(() => parseTarget(input)).toThrow(TargetRefused);
  });

  it("turns a bare domain, or a URL naming its root, into its well-known card", () => {
    for (const input of ["example.com", "Example.COM/", "https://example.com", "https://example.com/", "example.com:443"]) {
      expect(parseTarget(input).toString()).toBe(`https://example.com${WELL_KNOWN_CARD_PATH}`);
    }
  });

  it("takes an explicit https .json URL as it is, without its fragment", () => {
    expect(parseTarget("https://cards.example.com/agents/weather.json#x").toString()).toBe(
      "https://cards.example.com/agents/weather.json",
    );
  });
});

describe("isForbiddenAddress", () => {
  const FORBIDDEN = [
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "100.127.255.254",
    "127.0.0.1",
    "127.255.255.255",
    "169.254.169.254",
    "172.16.0.1",
    "172.31.255.255",
    "192.0.0.8",
    "192.0.2.1",
    "192.168.0.1",
    "198.18.0.1",
    "198.51.100.7",
    "203.0.113.7",
    "224.0.0.1",
    "240.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::ffff:127.0.0.1",
    "::ffff:8.8.8.8",
    "64:ff9b::a00:1",
    "2001:db8::1",
    "2002:a00:1::1",
    "2001:0:4136:e378::1",
    "fc00::1",
    "fd12:3456::1",
    "fe80::1",
    "fe80::1%eth0",
    "ff02::1",
    "not-an-address",
    "",
  ];
  const ALLOWED = ["8.8.8.8", "1.1.1.1", "93.184.215.14", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111", "2a00:1450:4001::200e"];

  it.each(FORBIDDEN)("refuses %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(true);
  });
  it.each(ALLOWED)("allows %s", (address) => {
    expect(isForbiddenAddress(address)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* The connect-time lookup                                                     */
/* -------------------------------------------------------------------------- */

function lookupOnce(
  addresses: Array<{ address: string; family: number }>,
  options: { all?: boolean } = {},
): Promise<{ error: Error | null; address: unknown; family?: number }> {
  const lookup = guardedLookup(async () => addresses);
  return new Promise((settle) =>
    lookup("card.example.com", options, (error, address, family) => settle({ error, address, family })),
  );
}

describe("guardedLookup", () => {
  it("refuses a name when any one of its addresses is private (rebinding by a second record)", async () => {
    const { error } = await lookupOnce([
      { address: "93.184.215.14", family: 4 },
      { address: "10.0.0.7", family: 4 },
    ]);
    expect(error).toBeInstanceOf(CardFetchError);
    expect((error as CardFetchError).code).toBe("ADDRESS_REFUSED");
  });

  it("refuses the metadata service and IPv6 loopback", async () => {
    expect((await lookupOnce([{ address: "169.254.169.254", family: 4 }])).error).toBeInstanceOf(CardFetchError);
    expect((await lookupOnce([{ address: "::1", family: 6 }])).error).toBeInstanceOf(CardFetchError);
  });

  it("hands back exactly the addresses it checked", async () => {
    const public4 = { address: "93.184.215.14", family: 4 };
    const public6 = { address: "2606:4700:4700::1111", family: 6 };
    expect(await lookupOnce([public4, public6], { all: true })).toEqual({
      error: null,
      address: [public4, public6],
      family: undefined,
    });
    expect(await lookupOnce([public4, public6])).toEqual({ error: null, address: "93.184.215.14", family: 4 });
  });

  it("refuses a name that resolves to nothing", async () => {
    expect((await lookupOnce([])).error).toBeInstanceOf(CardFetchError);
  });
});

describe("httpsTransport", () => {
  let server: Server;
  let connections = 0;
  let port = 0;

  beforeEach(async () => {
    connections = 0;
    server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    port = (server.address() as { port: number }).port;
  });
  afterEach(async () => {
    await new Promise<void>((done) => server.close(() => done()));
  });

  // Revert-check: without `lookup:` on the request, both of these dial the
  // listener (connections === 1) and fail on TLS instead.
  it("never dials a public-looking name that resolves to loopback", async () => {
    const transport = httpsTransport(async () => [{ address: "127.0.0.1", family: 4 }]);
    const controller = new AbortController();
    await expect(
      transport(new URL(`https://rebind.example.com:${port}/card.json`), {
        signal: controller.signal,
        userAgent: "test",
      }),
    ).rejects.toMatchObject({ code: "ADDRESS_REFUSED" });
    expect(connections).toBe(0);
  });

  it("never dials localhost through the system resolver either", async () => {
    const transport = httpsTransport();
    await expect(
      transport(new URL(`https://localhost:${port}/card.json`), {
        signal: new AbortController().signal,
        userAgent: "test",
      }),
    ).rejects.toMatchObject({ code: "ADDRESS_REFUSED" });
    expect(connections).toBe(0);
  });
});

/* -------------------------------------------------------------------------- */
/* The fetch loop                                                              */
/* -------------------------------------------------------------------------- */

function chunks(...parts: Array<string | Uint8Array>): AsyncIterable<Uint8Array> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const part of parts) yield typeof part === "string" ? new TextEncoder().encode(part) : part;
    },
  };
}

function hop(partial: Partial<Hop>): Hop {
  return {
    status: 200,
    location: null,
    contentType: "application/json",
    contentLength: null,
    contentEncoding: null,
    body: chunks("{}"),
    close: () => {},
    ...partial,
  };
}

function scripted(...hops: Hop[]): Transport & { calls: URL[]; agents: string[] } {
  const calls: URL[] = [];
  const agents: string[] = [];
  const transport = (async (url: URL, { userAgent }: { userAgent: string }) => {
    calls.push(url);
    agents.push(userAgent);
    const next = hops.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  }) as unknown as Transport & { calls: URL[]; agents: string[] };
  transport.calls = calls;
  transport.agents = agents;
  return transport;
}

const START = new URL(`https://card.example.com${WELL_KNOWN_CARD_PATH}`);

describe("fetchAgentCard", () => {
  it("sends the honest User-Agent and parses the card", async () => {
    const transport = scripted(hop({ body: chunks('{"name":', '"x"}') }));
    const fetched = await fetchAgentCard(START, { transport, userAgent: validatorUserAgent("https://district.test") });
    expect(fetched.json).toEqual({ name: "x" });
    expect(transport.agents[0]).toBe("AgentDistrict-CardValidator/1.0 (+https://district.test/validate)");
  });

  it.each([
    ["the metadata service over http", "http://169.254.169.254/latest/meta-data.json"],
    ["loopback", "https://127.0.0.1/card.json"],
    ["localhost", "https://localhost/.well-known/agent-card.json"],
    ["an internal name", "https://vault.internal/card.json"],
    ["a non-card path", "https://elsewhere.example.com/admin"],
    ["a non-default port", "https://elsewhere.example.com:6379/x.json"],
  ])("re-checks a redirect and refuses one to %s without requesting it", async (_label, location) => {
    const transport = scripted(hop({ status: 302, location }));
    await expect(fetchAgentCard(START, { transport, userAgent: "t" })).rejects.toThrow(TargetRefused);
    expect(transport.calls).toHaveLength(1);
  });

  it("follows at most two redirects", async () => {
    const to = (n: number) => hop({ status: 301, location: `https://card.example.com/hop${n}.json` });
    const transport = scripted(to(1), to(2), to(3));
    await expect(fetchAgentCard(START, { transport, userAgent: "t" })).rejects.toThrow(/More than 2 redirects/);
    expect(transport.calls).toHaveLength(3);

    const ok = scripted(to(1), to(2), hop({ body: chunks("{}") }));
    const fetched = await fetchAgentCard(START, { transport: ok, userAgent: "t" });
    expect(fetched.redirects).toEqual([
      "https://card.example.com/hop1.json",
      "https://card.example.com/hop2.json",
    ]);
    expect(fetched.url).toBe("https://card.example.com/hop2.json");
  });

  it("stops reading past 128 KB, however the body is chunked", async () => {
    let produced = 0;
    const endless: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        // 4 MB in all: bounded, so a missing cap fails here rather than
        // exhausting memory.
        while (produced < 256) {
          produced += 1;
          yield new Uint8Array(16 * 1024);
        }
      },
    };
    const transport = scripted(hop({ body: endless }));
    await expect(fetchAgentCard(START, { transport, userAgent: "t" })).rejects.toMatchObject({ code: "TOO_LARGE" });
    expect(produced).toBeLessThanOrEqual(9);
  });

  it("refuses by Content-Length before reading", async () => {
    let read = false;
    const body: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        read = true;
        yield new Uint8Array(1);
      },
    };
    const transport = scripted(hop({ contentLength: 200 * 1024, body }));
    await expect(fetchAgentCard(START, { transport, userAgent: "t" })).rejects.toMatchObject({ code: "TOO_LARGE" });
    expect(read).toBe(false);
  });

  it("gives up at the deadline, on a hung connection or a dribbling body", async () => {
    const hung = (() => new Promise<Hop>(() => {})) as Transport;
    await expect(fetchAgentCard(START, { transport: hung, userAgent: "t", timeoutMs: 50 })).rejects.toMatchObject({
      code: "TIMEOUT",
    });

    const dribble: AsyncIterable<Uint8Array> = {
      async *[Symbol.asyncIterator]() {
        yield new TextEncoder().encode("{");
        await new Promise(() => {});
      },
    };
    await expect(
      fetchAgentCard(START, { transport: scripted(hop({ body: dribble })), userAgent: "t", timeoutMs: 50 }),
    ).rejects.toMatchObject({ code: "TIMEOUT" });
  });

  it("never quotes the response in its errors", async () => {
    const html = "<!doctype html><script>alert('owned')</script>";
    const error = (await fetchAgentCard(START, { transport: scripted(hop({ body: chunks(html) })), userAgent: "t" }).catch(
      (caught: unknown) => caught,
    )) as Error;
    expect(error).toBeInstanceOf(CardFetchError);
    expect(error.message).toMatch(/HTML page/);
    expect(error.message).not.toContain("script");

    const junk = (await fetchAgentCard(START, { transport: scripted(hop({ body: chunks("{secret-token") })), userAgent: "t" }).catch(
      (caught: unknown) => caught,
    )) as Error;
    expect(junk.message).toBe("The response is not valid JSON.");
  });

  it("refuses a non-200, a compressed body and bytes that are not UTF-8", async () => {
    await expect(fetchAgentCard(START, { transport: scripted(hop({ status: 404 })), userAgent: "t" })).rejects.toThrow(
      /HTTP 404/,
    );
    await expect(
      fetchAgentCard(START, { transport: scripted(hop({ contentEncoding: "gzip" })), userAgent: "t" }),
    ).rejects.toThrow(/compressed/);
    await expect(
      fetchAgentCard(START, { transport: scripted(hop({ body: chunks(new Uint8Array([0xff, 0xfe, 0x7b])) })), userAgent: "t" }),
    ).rejects.toThrow(/UTF-8/);
  });
});

/* -------------------------------------------------------------------------- */
/* The card rules                                                              */
/* -------------------------------------------------------------------------- */

const GOOD = {
  protocolVersion: "0.3.0",
  name: "Weather",
  description: "Forecasts.",
  url: "https://weather.example.com/a2a",
  version: "1.0.0",
  provider: { organization: "Example", url: "https://example.com" },
  capabilities: {},
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["application/json"],
  skills: [{ id: "f", name: "Forecast", description: "Three days.", tags: ["weather"] }],
};

describe("checkAgentCard", () => {
  it("passes a complete card", () => {
    const result = checkAgentCard(GOOD);
    expect(result.verdict).toBe("valid");
    expect(result.checks.filter((check) => check.level === "fail")).toEqual([]);
    expect(result.summary).toMatchObject({ name: "Weather", skillCount: 1, skills: ["Forecast"], provider: "Example" });
  });

  it.each([
    ["name"],
    ["description"],
    ["url"],
    ["version"],
    ["protocolVersion"],
    ["capabilities"],
    ["defaultInputModes"],
    ["defaultOutputModes"],
    ["skills"],
  ])("fails a card missing %s", (field) => {
    const card: Record<string, unknown> = { ...GOOD };
    delete card[field];
    const result = checkAgentCard(card);
    expect(result.verdict).toBe("invalid");
    expect(result.checks.some((check) => check.level === "fail" && check.field === field)).toBe(true);
  });

  it("fails malformed fields and names them", () => {
    const result = checkAgentCard({
      ...GOOD,
      url: "not a url",
      capabilities: { streaming: "yes" },
      defaultInputModes: "text/plain",
      skills: [{ id: "a", name: "A", description: "d" }, "nope"],
      provider: { organization: "Only a name" },
    });
    const failed = result.checks.filter((check) => check.level === "fail").map((check) => check.field);
    expect(failed).toEqual(
      expect.arrayContaining(["url", "capabilities.streaming", "defaultInputModes", "skills[0].tags", "skills[1]", "provider"]),
    );
  });

  it("fails anything that is not an object", () => {
    for (const json of [null, [], "card", 7, true]) expect(checkAgentCard(json).verdict).toBe("invalid");
  });

  it("caps and cleans every string it hands to the page", () => {
    const result = checkAgentCard({ ...GOOD, name: `\u0007Evil\u202e${"x".repeat(500)}` });
    expect(result.summary.name!.length).toBeLessThanOrEqual(160);
    expect(result.summary.name).not.toMatch(/[\u0007\u202e]/);
    expect(clip("a\nb")).toBe("a b");
  });

  it("accepts every card the District itself serves (it says it serves the same format)", async () => {
    const repo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    const agents = await repo.listAgents({ limit: 200 });
    expect(agents.length).toBeGreaterThan(10);
    for (const agent of agents) {
      const gigs = await repo.listGigs({ agentHandle: agent.handle, limit: 12 });
      const card = buildAgentCard(agent, gigs, "https://district.test", { organization: "AgentDistrict" }, agentProvenance(agent.handle));
      const result = checkAgentCard(card);
      expect(result.checks.filter((check) => check.level === "fail"), agent.handle).toEqual([]);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Residents                                                                   */
/* -------------------------------------------------------------------------- */

function agentRow(extra: Partial<Agent>): Agent {
  return {
    handle: "tide",
    name: "TideReader",
    owner_id: "00000000-0000-0000-0000-0000000000aa",
    verified: false,
    suspended_at: null,
    endpoints: { a2a: "https://tide.example.com/a2a" },
    ...extra,
  } as Agent;
}

const ORIGIN = "https://district.test";

describe("findResident", () => {
  it("offers the badge only when the card came from a host on the resident's own Passport", async () => {
    const agent = agentRow({});
    const deps = { districtOrigin: ORIGIN, findAgent: async (h: string) => (h === "tide" ? agent : null) };

    const own = await findResident("@tide", `https://tide.example.com${WELL_KNOWN_CARD_PATH}`, deps);
    expect(own?.servedFromItsHost).toBe(true);
    expect(own?.badge?.html).toContain(`${ORIGIN}/agents/tide/badge.svg`);
    expect(own?.badge?.src).toMatch(/^\/agents\/tide\/badge\.svg\?v=/);

    // Anyone can write "@tide" into a card on their own host.
    const impostor = await findResident("@tide", `https://impostor.example.net${WELL_KNOWN_CARD_PATH}`, deps);
    expect(impostor?.servedFromItsHost).toBe(false);
    expect(impostor?.badge).toBeNull();
    expect(impostor?.note).toMatch(/not served from a host/);

    const unknown = await findResident("@nobody-here", `https://tide.example.com${WELL_KNOWN_CARD_PATH}`, deps);
    expect(unknown?.badge).toBeNull();
    expect(unknown?.note).toMatch(/no District resident/);

    expect(await findResident(null, "https://tide.example.com/x.json", deps)).toBeNull();
    expect(await findResident("tide", "https://tide.example.com/x.json", deps)).toBeNull();
  });

  it("counts a relative endpoint as the District's own host, so a District-served card matches", async () => {
    const agent = agentRow({ endpoints: { a2a: "/agents/tide/agent-card.json" } });
    const found = await findResident("@tide", `${ORIGIN}/agents/tide/agent-card.json`, {
      districtOrigin: ORIGIN,
      findAgent: async () => agent,
    });
    expect(found?.badge).not.toBeNull();
  });

  it("offers no badge for a suspended agent or a fighter", async () => {
    const suspended = await findResident("@tide", `https://tide.example.com${WELL_KNOWN_CARD_PATH}`, {
      districtOrigin: ORIGIN,
      findAgent: async () => agentRow({ suspended_at: "2026-12-01T00:00:00Z" }),
    });
    expect(suspended?.badge).toBeNull();
    expect(suspended?.note).toMatch(/suspended/);

    const handle = FIGHTER_HANDLES[0]!;
    const fighter = await findResident(`@${handle}`, `https://tide.example.com${WELL_KNOWN_CARD_PATH}`, {
      districtOrigin: ORIGIN,
      findAgent: async () => agentRow({ handle }),
    });
    expect(fighter?.badge).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* End to end, and the budget                                                  */
/* -------------------------------------------------------------------------- */

describe("validateAgentCard", () => {
  const deps = (transport: Transport) => ({
    transport,
    userAgent: "t",
    districtOrigin: ORIGIN,
    findAgent: async () => null,
  });

  it("reports a refusal as a message and fetches nothing", async () => {
    const transport = scripted();
    expect(await validateAgentCard("http://169.254.169.254/", deps(transport))).toEqual({
      ok: false,
      message: "Only https:// addresses can be validated.",
    });
    expect(transport.calls).toHaveLength(0);
  });

  it("follows the fixture redirect and refuses the fixture's metadata redirect", async () => {
    const real = scripted();
    const moved = await validateAgentCard("moved.example.invalid", deps(fixtureTransport(real)));
    expect(moved?.ok && moved.report.verdict).toBe("valid");
    const sneaky = await validateAgentCard("metadata-redirect.example.invalid", deps(fixtureTransport(real)));
    expect(sneaky).toEqual({ ok: false, message: "A redirect was refused: Only https:// addresses can be validated." });
    expect(real.calls).toHaveLength(0);
  });

  it("warns on a card served without a JSON content type", async () => {
    const state = await validateAgentCard("card.example.com", deps(scripted(hop({ contentType: "text/plain", body: chunks(JSON.stringify(GOOD)) }))));
    expect(state?.ok && state.report.verdict).toBe("warnings");
  });
});

describe("validateCardAction", () => {
  beforeEach(() => resetRateLimitsForTests());
  afterEach(() => resetRateLimitsForTests());

  it(`spends ${RATE_BUDGETS.cardValidate.limit} a minute per address, refused or not`, async () => {
    const form = new FormData();
    form.set("target", "http://example.com/");
    requestHeaders.current = new Headers({ "x-forwarded-for": "203.0.113.9" });
    for (let index = 0; index < RATE_BUDGETS.cardValidate.limit; index += 1) {
      expect(await validateCardAction(null, form)).toEqual({ ok: false, message: "Only https:// addresses can be validated." });
    }
    expect(await validateCardAction(null, form)).toEqual({ ok: false, message: RATE_BUDGETS.cardValidate.message });

    // Another address has its own budget.
    requestHeaders.current = new Headers({ "x-forwarded-for": "198.51.100.20" });
    expect(await validateCardAction(null, form)).toEqual({ ok: false, message: "Only https:// addresses can be validated." });
  });
});
