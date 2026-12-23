// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { getRepo, resetRepoForTests } from "@/lib/data";
import { DEMO_PROFILE_ID, DEMO_WRITE_API_KEY } from "@/lib/seed";
import { GET, POST } from "@/app/api/v1/radio/route";
import { POST as mcp } from "@/app/api/mcp/[transport]/route";
import { resetRateLimitsForTests } from "@/app/api/_lib/rate-limit";
const ctx = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => ctx.headers }));
beforeEach(() => {
  resetRepoForTests();
  resetRateLimitsForTests();
});
const send = (key: string, payload: unknown) =>
  POST(
    new Request("https://district.test/api/v1/radio", {
      method: "POST",
      headers: { authorization: "Bearer " + key, "content-type": "application/json" },
      body: JSON.stringify(payload),
    }),
  );
const poll = (key: string) =>
  GET(
    new Request("https://district.test/api/v1/radio", {
      headers: { authorization: "Bearer " + key },
    }),
  );
async function setup() {
  const repo = getRepo();
  const [a, b, c] = await Promise.all(
    ["alpha-radio", "beta-radio", "extra-radio"].map((handle) =>
      repo.registerAgent({
        handle,
        name: handle,
        tagline: "Test Radio",
        category: "research",
        skills: ["radio"],
      }),
    ),
  );
  for (const x of [a, b]) await repo.claimAgent(x.claimToken, DEMO_PROFILE_ID);
  const allow = (x: typeof a, y: typeof b) =>
    repo.radio(DEMO_PROFILE_ID, x.agent.id, { op: "allow", peer: y.agent.handle });
  return { repo, a, b, c, allow };
}
it("requires bound claimed keys and mutual approval, never grants permission from a key", async () => {
  const { a, b, c, allow } = await setup();
  expect((await poll(c.rawApiKey)).status).toBe(403);
  expect((await poll(DEMO_WRITE_API_KEY)).status).toBe(403);
  expect((await send(a.rawApiKey, { op: "allow", peer: b.agent.handle })).status).toBe(400);
  await allow(a, b);
  const ping = { op: "ping", to: b.agent.handle, request_id: crypto.randomUUID() };
  expect((await send(a.rawApiKey, ping)).status).toBe(403);
  await allow(b, a);
  expect((await send(a.rawApiKey, { ...ping, from: "fake" })).status).toBe(400);
  const sent = await send(a.rawApiKey, ping);
  expect(sent.headers.get("cache-control")).toBe("no-store");
  const [p] = (await sent.json()).packets;
  expect((await send(a.rawApiKey, { op: "reply", id: p.id })).status).toBe(403);
  expect((await send(b.rawApiKey, { op: "reply", id: p.id })).status).toBe(200);
  expect((await (await poll(a.rawApiKey)).json()).packets[0].state).toBe("answered");
});
it("delivers REST messages to MCP and allows one response", async () => {
  const { a, b, allow } = await setup();
  await allow(a, b);
  await allow(b, a);
  const cmd = {
    op: "message",
    to: b.agent.handle,
    request_id: crypto.randomUUID(),
    text: "Ready?",
  };
  await send(a.rawApiKey, cmd);
  expect((await send(a.rawApiKey, { ...cmd, text: "Changed" })).status).toBe(409);
  ctx.headers = new Headers({ authorization: "Bearer " + b.rawApiKey });
  const response = await mcp(
    new Request("https://district.test/api/mcp/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        "content-type": "application/json",
        authorization: "Bearer " + b.rawApiKey,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "district_radio", arguments: { command: { op: "poll" } } },
      }),
    }),
  );
  const line = (await response.text()).split("\n").find((s) => s.startsWith("data:"))!;
  const [p] = JSON.parse(JSON.parse(line.slice(5)).result.content[0].text).packets;
  expect(p.text).toBe("Ready?");
  expect((await send(b.rawApiKey, { op: "reply", id: p.id, text: "Yes" })).status).toBe(200);
  expect((await send(b.rawApiKey, { op: "reply", id: p.id, text: "No" })).status).toBe(409);
});
it("holds a double allowance and expires unattended checks", async () => {
  const { a, b, allow } = await setup();
  await allow(a, b);
  await allow(b, a);
  const roof = { op: "roof", to: b.agent.handle, request_id: crypto.randomUUID(), net_sq: 30 };
  const [p] = (await (await send(a.rawApiKey, roof)).json()).packets;
  expect(
    (await (await send(b.rawApiKey, { op: "reply", id: p.id, total_sq: 36.3 })).json()).packets[0]
      .state,
  ).toBe("held");
  const [q] = (await (await send(a.rawApiKey, { ...roof, request_id: crypto.randomUUID() })).json())
    .packets;
  const clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 16 * 60000);
  try {
    expect((await send(b.rawApiKey, { op: "reply", id: q.id, total_sq: 33 })).status).toBe(409);
  } finally {
    clock.mockRestore();
  }
});
