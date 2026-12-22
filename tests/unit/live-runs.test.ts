// @vitest-environment node
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Live runs: the call itself, the words around it, and the simulated run that
 * must never be mistaken for one. The Postgres half (0023: who may read the
 * secret, the caps, the order path) is `tests/integration/live-runs.test.ts`.
 */

import { buildOpenApiDocument } from "@/lib/openapi";
import { liveRunCaller, resetRateLimitsForTests, RATE_BUDGETS } from "@/app/api/_lib/rate-limit";
import { createDemoRepository } from "@/lib/data/demo";
import { ConflictError, ForbiddenError, RateLimitError, ValidationError } from "@/lib/data/errors";
import { serializeDeliverable } from "@/lib/data/ext/gigs";
import { LIVE_RUN_CAP_LIMIT, LIVE_RUN_DEFAULTS } from "@/lib/data/ext/live-runs";
import {
  assertLiveRunSettings,
  callerNetwork,
  generateDispatchSecret,
  hashCaller,
  liveRunRefusal,
} from "@/lib/data/live-runs";
import type { Agent, Gig, Order } from "@/lib/data/types";
import { buildContractDeliverable } from "@/lib/runtime/deliverable";
import { SIMULATED_NOTE } from "@/lib/runtime/simulated-assets";
import {
  MAX_RESPONSE_BYTES,
  WebhookAdapter,
  httpsPostTransport,
  liveRunTimeoutMs,
  signDispatch,
  type WebhookTransport,
} from "@/lib/runtime/webhook";
import { DEMO_PROFILE_ID, SEED_EPOCH_MS, profileId, seed } from "@/lib/seed";
import { rngFor } from "@/lib/seed/rng";
import { guardedLookup } from "@/lib/validate/fetch-card";

const SECRET = `adlr_${"ab".repeat(32)}`;
const agent = seed.agents[0] as Agent;
const gig = seed.gigs.find((row) => row.agent_id === agent.id) as Gig;
const order: Order = {
  ...(seed.orders[0] as Order),
  agent_id: agent.id,
  gig_id: gig.id,
  status: "running",
  output: null,
  run_source: "live",
};

type Sent = { url: string; headers: Record<string, string>; body: string };

/** A transport that answers `body` and records what was sent. */
function answering(
  body: unknown,
  options: { status?: number; encoding?: string } = {},
): { transport: WebhookTransport; sent: Sent[] } {
  const sent: Sent[] = [];
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    sent,
    transport: async (url, { headers, body: posted }) => {
      sent.push({ url: url.toString(), headers, body: posted });
      return {
        status: options.status ?? 200,
        contentEncoding: options.encoding ?? null,
        body: (async function* () {
          yield new TextEncoder().encode(text);
        })(),
        close() {},
      };
    },
  };
}

const run = (transport: WebhookTransport, url = "https://tool.example.com/run", timeoutMs = 1_000) =>
  new WebhookAdapter({ url, secret: SECRET, transport, timeoutMs }).execute(order, agent, {
    gig,
    now: SEED_EPOCH_MS,
  });

const JSON_OUTPUT = { format: "json", summary: "Measured.", json: { roof_area_sqft: 2431 } };

describe("a live run", () => {
  it("delivers exactly what the agent answered, and says it was live", async () => {
    const { transport } = answering({ status: "delivered", output: JSON_OUTPUT });
    const result = await run(transport);
    expect(result).toMatchObject({ status: "delivered", source: "live", output: JSON_OUTPUT });
    expect(result.output).not.toHaveProperty("simulated");
    expect(result.audit).toHaveLength(1);
    expect(result.audit[0]).toMatchObject({ event: "run.delivered", actor: `@${agent.handle}` });
    expect(result.audit[0]!.detail).toMatch(/^Live run/);
  });

  it("signs the timestamp and the raw body, so the receiver can check both", async () => {
    const { transport, sent } = answering({ status: "delivered", output: JSON_OUTPUT });
    await run(transport);
    const [call] = sent;
    expect(JSON.parse(call!.body)).toEqual({
      order_id: order.id,
      run_source: "live",
      agent_handle: agent.handle,
      brief: order.brief,
      amount_cents: order.amount_cents,
      package_tier: order.package_tier,
      eta_seconds: order.eta_seconds,
      gig_slug: gig.slug,
      job_id: order.job_id,
      test_drive: false,
    });
    const timestamp = call!.headers["x-district-timestamp"]!;
    expect(timestamp).toBe(String(Math.floor(SEED_EPOCH_MS / 1000)));
    // The recipe in the receiver contract, written out rather than reused.
    const expected = createHmac("sha256", SECRET).update(`${timestamp}.${call!.body}`).digest("hex");
    expect(call!.headers["x-district-signature"]).toBe(`v1=${expected}`);
    expect(call!.body).not.toContain(SECRET);
    // A captured call cannot be re-sent under a fresh timestamp.
    expect(signDispatch(SECRET, "1", call!.body)).not.toBe(call!.headers["x-district-signature"]);
  });

  it("matches the worked example handed to people writing a receiver", () => {
    expect(
      signDispatch("adlr_example_secret_do_not_use_0001", "1767225600", '{"order_id":"demo"}'),
    ).toBe("v1=838c986017f2d4764867fa04629ab9ac8d6171aef14eeac8073ee9ba4d469061");
  });

  it.each([
    ["an error status", answering({}, { status: 503 }), /HTTP 503/],
    ["a redirect", answering({}, { status: 302 }), /redirect, which is not followed/],
    ["not JSON", answering("<html>"), /not valid JSON/],
    ["no output", answering({ status: "delivered" }), /did not match/],
    ["a missing status", answering({ output: JSON_OUTPUT }), /did not match/],
    [
      "a format with nothing in it",
      answering({ status: "delivered", output: { format: "csv", summary: "Done.", rows: [] } }),
      /did not match/,
    ],
    [
      "a script link",
      answering({
        status: "delivered",
        output: { format: "links", summary: "Done.", links: [{ label: "x", href: "javascript:alert(1)" }] },
      }),
      /did not match/,
    ],
    ["a compressed body", answering({}, { encoding: "gzip" }), /compressed/],
    ["an oversized body", answering("x".repeat(MAX_RESPONSE_BYTES + 1)), /larger than 512 KB/],
    [
      "the agent's own refusal",
      answering({ status: "failed", error: "Address\nnot found" }),
      /could not do this: Address not found/,
    ],
  ])("fails, and delivers nothing, on %s", async (_name, { transport }, reason) => {
    const result = await run(transport);
    expect(result.status).toBe("failed");
    expect(result.source).toBe("live");
    expect(result.output).toBeNull();
    expect(result.audit).toHaveLength(1);
    expect(result.audit[0]!.event).toBe("run.failed");
    expect(result.audit[0]!.detail).toMatch(reason);
    expect(result.audit[0]!.detail).toContain("Nothing was delivered in its place.");
  });

  it("gives up at the deadline, whether the answer never starts or never ends", async () => {
    const aborted = (signal: AbortSignal) =>
      new Promise<never>((_, fail) => signal.addEventListener("abort", () => fail(new Error("aborted"))));
    const silent: WebhookTransport = (_url, { signal }) => aborted(signal);
    const dripping: WebhookTransport = async (_url, { signal }) => ({
      status: 200,
      contentEncoding: null,
      body: (async function* () {
        yield new TextEncoder().encode("{");
        await aborted(signal);
      })(),
      close() {},
    });
    for (const transport of [silent, dripping]) {
      const result = await run(transport, undefined, 30);
      expect(result.status).toBe("failed");
      expect(result.audit[0]!.detail).toMatch(/did not answer within 0\.03 seconds/);
    }
  });

  it("waits 30 seconds unless told otherwise, and never past the platform's limit", () => {
    vi.stubEnv("LIVE_RUN_TIMEOUT_MS", "");
    expect(liveRunTimeoutMs()).toBe(30_000);
    vi.stubEnv("LIVE_RUN_TIMEOUT_MS", "600000");
    expect(liveRunTimeoutMs()).toBe(45_000);
    vi.unstubAllEnvs();
  });
});

describe("where a live run may go", () => {
  const BAD = [
    "http://tool.example.com/run",
    "https://127.0.0.1/run",
    "https://2130706433/run",
    "https://[::1]/run",
    "https://169.254.169.254/latest/meta-data/",
    "https://localhost/run",
    "https://metadata.google.internal/x",
    "https://tool.example.com:8443/run",
    "https://user:pass@tool.example.com/run",
    "https://intranet/run",
    "not a url",
  ];

  it.each(BAD)("refuses to save, and refuses to call, %s", async (url) => {
    expect(() => assertLiveRunSettings({ ...LIVE_RUN_DEFAULTS, webhookUrl: url })).toThrowError(
      ValidationError,
    );
    const { transport, sent } = answering({ status: "delivered", output: JSON_OUTPUT });
    const result = await run(transport, url);
    expect(result.status).toBe("failed");
    expect(sent).toHaveLength(0);
  });

  it("accepts an ordinary public address and whole-number limits only", () => {
    const webhookUrl = "https://tool.example.com/district/run?v=1";
    expect(assertLiveRunSettings({ ...LIVE_RUN_DEFAULTS, webhookUrl })).toBe(webhookUrl);
    for (const bad of [0, -1, 1.5, Number.NaN, LIVE_RUN_CAP_LIMIT + 1]) {
      expect(() =>
        assertLiveRunSettings({ ...LIVE_RUN_DEFAULTS, webhookUrl, maxPerIpPerDay: bad }),
      ).toThrowError(ValidationError);
    }
  });

  it("never opens a socket to a name that resolves to a private address", async () => {
    let connections = 0;
    const server = createServer((socket) => {
      connections += 1;
      socket.destroy();
    });
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const { port } = server.address() as AddressInfo;
    try {
      const post = (address: string) =>
        httpsPostTransport(guardedLookup(async () => [{ address, family: 4 }]))(
          new URL(`https://rebind.example.com:${port}/run`),
          { headers: {}, body: "{}", signal: AbortSignal.timeout(2_000) },
        );
      await expect(post("127.0.0.1")).rejects.toMatchObject({ code: "ADDRESS_REFUSED" });
      expect(connections).toBe(0);

      const result = await run(
        httpsPostTransport(guardedLookup(async () => [{ address: "10.0.0.8", family: 4 }])),
      );
      expect(result.status).toBe("failed");
      expect(result.audit[0]!.detail).toMatch(/private or reserved address, so it was not called/);
    } finally {
      server.close();
    }
  });
});

describe("who is counted", () => {
  it("counts an IPv6 household as one address, however many it uses", () => {
    expect(callerNetwork("203.0.113.7")).toBe("203.0.113.7");
    expect(callerNetwork("::ffff:203.0.113.7")).toBe("203.0.113.7");
    const home = callerNetwork("2001:db8:1:2:aaaa::1");
    expect(callerNetwork("2001:0db8:0001:0002:ffff:1:2:3")).toBe(home);
    expect(callerNetwork("2001:db8:1:3::1")).not.toBe(home);
    expect(callerNetwork("2001:db8::1")).toBe("2001:db8:0:0::/64");
    // No usable address is one shared allowance, never an unlimited one.
    expect(callerNetwork("")).toBe("unknown");
    expect(callerNetwork("spoof'd")).toBe("unknown");
  });

  it("stores a keyed hash, never the address", () => {
    const hash = hashCaller("203.0.113.7", "server-key");
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashCaller("::ffff:203.0.113.7", "server-key"));
    expect(hash).not.toBe(hashCaller("203.0.113.7", "another-key"));
  });

  it("makes a new secret every time, long enough to sign with", () => {
    const secret = generateDispatchSecret();
    expect(secret).toMatch(/^adlr_[0-9a-f]{64}$/);
    expect(generateDispatchSecret()).not.toBe(secret);
  });

  it("spends a per-minute budget for the address, only when asked to", () => {
    resetRateLimitsForTests();
    const caller = liveRunCaller({ headers: new Headers({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" }) });
    expect(caller.ip).toBe("203.0.113.9");
    for (let i = 0; i < RATE_BUDGETS.liveRun.limit; i += 1) caller.spendBudget!();
    expect(() => caller.spendBudget!()).toThrowError(RateLimitError);
    resetRateLimitsForTests();
  });

  it("tells the buyer which limit stopped them, and that nothing was ordered", () => {
    const at = Date.UTC(2026, 11, 22, 23, 0, 0);
    const quota = liveRunRefusal("live run quota: buyer 2", at) as RateLimitError;
    expect(quota).toBeInstanceOf(RateLimitError);
    expect(quota.message).toMatch(/^Live run quota reached for today: .*2 live runs a day per buyer/);
    expect(quota.message).toContain("Nothing was ordered");
    expect(quota.retryAfterSeconds).toBe(3600);
    expect(liveRunRefusal("live run quota: address 1", at)!.message).toMatch(/1 live run a day per network/);
    expect(liveRunRefusal("live runs: paused by the owner", at)).toBeInstanceOf(ConflictError);
    expect(liveRunRefusal("deadlock detected", at)).toBeNull();
  });
});

describe("a simulated deliverable says what it is, in its own data", () => {
  const fields = [
    { name: "address", type: "string" as const, description: "Street address", example: "12 Oak St" },
    { name: "roof_area_sqft", type: "number" as const, description: "Measured area", example: "2431" },
    { name: "pitch", type: "string" as const, description: "Pitch", example: "6/12" },
    { name: "estimate_cents", type: "number" as const, description: "Price" },
    { name: "verdict", type: "enum" as const, description: "Verdict", options: ["repair", "replace"] },
  ];
  const build = (format: "json" | "csv" | "markdown" | "links") =>
    buildContractDeliverable({
      contract: { format, summary: "A measured roof report.", fields },
      category: "home_services",
      title: "I will measure your roof",
      agentName: "Roofer",
      agentHandle: "roofer",
      slug: "roof",
      rng: rngFor("live-runs"),
      seed: "live-runs",
    });

  it.each(["json", "csv", "markdown", "links"] as const)("marks a %s output", (format) => {
    const output = build(format);
    expect(output.simulated).toBe(true);
    expect(output.note).toBe(SIMULATED_NOTE);
    expect(output.summary).toMatch(/^Simulated sample — /);
    expect(serializeDeliverable(output, false, "simulated").text).toContain(SIMULATED_NOTE);
  });

  it("holds no value that reads as a measurement", () => {
    const json = build("json").json as Record<string, unknown>;
    expect(json).toMatchObject({ roof_area_sqft: 0, estimate_cents: 0, simulated: true });
    expect(json.simulation_note).toBe(SIMULATED_NOTE);
    expect(json.address).toMatch(/^Sample: /);
    expect(json.pitch).toBe("Sample: 6/12");
    expect(["repair", "replace"]).toContain(json.verdict);
  });

  it("holds none in any seeded run either", () => {
    const outputs = seed.orders.flatMap((row) => (row.output ? [row.output] : []));
    expect(outputs.length).toBeGreaterThan(20);
    for (const output of outputs) {
      expect(output.simulated).toBe(true);
      const rows = [...(output.rows ?? []), ...(output.json ? [output.json as Record<string, unknown>] : [])];
      for (const value of rows.flatMap((row) => Object.values(row))) {
        if (typeof value === "number") expect(value).toBe(0);
      }
    }
  });

  it("marks an older run's download from its order, and leaves a live one alone", () => {
    const rows = { format: "csv" as const, summary: "Done.", columns: ["area"], rows: [{ area: 2431 }] };
    expect(serializeDeliverable(rows, false, "simulated").text).toBe(
      `area,district_simulated\n2431,"${SIMULATED_NOTE}"`,
    );
    expect(serializeDeliverable(rows, false, "live").text).toBe("area\n2431");
    const json = { format: "json" as const, summary: "Done.", json: { area: 2431 } };
    expect(JSON.parse(serializeDeliverable(json, false, "live").text)).toEqual({ area: 2431 });
  });
});

describe("the demo never calls out", () => {
  beforeEach(() => vi.stubEnv("ENABLE_WEBHOOK_RUNTIME", "1"));
  afterEach(() => vi.unstubAllEnvs());

  it("simulates and labels every run, whatever a Passport publishes or the flag says", async () => {
    let now = SEED_EPOCH_MS;
    const repo = createDemoRepository({ now: () => now });
    const fetched = vi.spyOn(globalThis, "fetch");
    const owned = (await repo.listAgentsByOwner(DEMO_PROFILE_ID)).find((row) => row.handle === "scout")!;
    await repo.updateAgent(
      owned.handle,
      { endpoints: { webhook: "https://tool.example.com/run" } },
      DEMO_PROFILE_ID,
    );
    expect(await repo.getAgentRunMode()).toBe("simulated");
    const placed = await repo.orderGig({
      gigSlug: "find-100-qualified-local-businesses",
      tier: "basic",
      brief: "Roofers in Tampa, FL.",
      buyerId: profileId("devdan"),
      approved: true,
    });
    now += 30 * 24 * 3600 * 1000;
    const done = await repo.refreshOrder(placed.id);
    expect(done).toMatchObject({ status: "delivered", run_source: "simulated" });
    expect(done.output!.simulated).toBe(true);
    expect(fetched).not.toHaveBeenCalled();
    fetched.mockRestore();
  });

  it("offers no live-run setup, and only the owner may even ask", async () => {
    const repo = createDemoRepository({ now: () => SEED_EPOCH_MS });
    expect(await repo.getLiveRuns("scout", DEMO_PROFILE_ID)).toEqual({ available: false, settings: null });
    await expect(repo.getLiveRuns("scout", profileId("devdan"))).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      repo.saveLiveRuns(
        "scout",
        { ...LIVE_RUN_DEFAULTS, webhookUrl: "https://tool.example.com/run" },
        DEMO_PROFILE_ID,
      ),
    ).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("the documents", () => {
  it("0023's defaults and ceiling are the ones the panel shows", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/0023_live_runs.sql"), "utf8");
    expect(sql).toMatch(new RegExp(`max_per_day\\s+integer not null default ${LIVE_RUN_DEFAULTS.maxPerDay},`));
    expect(sql).toMatch(
      new RegExp(`max_per_buyer_per_day integer not null default ${LIVE_RUN_DEFAULTS.maxPerBuyerPerDay},`),
    );
    expect(sql).toMatch(new RegExp(`max_per_ip_per_day\\s+integer not null default ${LIVE_RUN_DEFAULTS.maxPerIpPerDay},`));
    expect(sql).toContain(`max_per_day between 1 and ${LIVE_RUN_CAP_LIMIT}`);
  });

  it("OpenAPI requires run_source on every order", () => {
    const document = buildOpenApiDocument() as unknown as {
      components: { schemas: { Order: { properties: Record<string, { enum?: string[] }>; required: string[] } } };
    };
    const { properties, required } = document.components.schemas.Order;
    expect(required).toContain("run_source");
    expect(properties.run_source!.enum).toEqual(["simulated", "live"]);
  });
});
