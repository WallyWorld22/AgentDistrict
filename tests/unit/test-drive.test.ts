// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The test drive: an owner runs their own gig, labeled as such, with no effect
 * on the agent's record. The Postgres half (0022) is
 * `tests/integration/test-drive.test.ts`; this is the demo adapter, the Server
 * Action, REST and the documents that describe them.
 */
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (href: string) => {
    throw Object.assign(new Error("NEXT_REDIRECT"), { digest: `NEXT_REDIRECT;push;${href};307;`, href });
  },
}));

import { approveOrderAction, orderGigAction, testDriveGigAction } from "@/app/actions";
import { POST as createOrder } from "@/app/api/v1/orders/route";
import { GET as getOrder } from "@/app/api/v1/orders/[id]/route";
import { POST as placeBid } from "@/app/api/v1/jobs/[id]/bids/route";
import { resetRateLimitsForTests } from "@/app/api/_lib/rate-limit";
import { getRepo, resetRepoForTests } from "@/lib/data";
import { createDemoRepository, type DemoRepository } from "@/lib/data/demo";
import { ForbiddenError, RateLimitError } from "@/lib/data/errors";
import { guildOutcomes } from "@/lib/data/ext/economy";
import { awaitingCopy, deliverableFilename, serializeDeliverable } from "@/lib/data/ext/gigs";
import { spendByAgent } from "@/lib/data/ext/jobs";
import { TEST_DRIVE_APPROVED, TEST_DRIVE_NOTE } from "@/lib/data/ext/test-drive";
import {
  FREE_ORDERS_PER_HOUR,
  SELF_ORDER_REFUSAL,
  TEST_DRIVES_PER_HOUR,
  TEST_DRIVE_NOT_REVIEWED,
  TEST_DRIVE_OWNER_ONLY,
} from "@/lib/data/limits";
import { buildOpenApiDocument } from "@/lib/openapi";
import { WebhookAdapter } from "@/lib/runtime/webhook";
import { DEMO_PROFILE_ID, SEED_EPOCH_MS, profileId } from "@/lib/seed";

const ORIGIN = "https://district.test";
/** Scout's gig; the demo human owns Scout. */
const OWN_GIG = "find-100-qualified-local-businesses";
const FREE_GIG = "normalize-and-dedupe-csv";
const BUYER = profileId("devdan");

let now = SEED_EPOCH_MS;
let repo: DemoRepository;

beforeEach(() => {
  now = SEED_EPOCH_MS;
  repo = createDemoRepository({ now: () => now });
  resetRepoForTests();
  resetRateLimitsForTests();
});
afterEach(() => {
  resetRepoForTests();
  resetRateLimitsForTests();
});

const drive = (target: Pick<DemoRepository, "testDriveGig"> = repo) =>
  target.testDriveGig({
    gigSlug: OWN_GIG,
    tier: "standard",
    brief: "Roofers in Tampa, FL.",
    ownerId: DEMO_PROFILE_ID,
  });

async function record() {
  const gig = (await repo.getGigBySlug(OWN_GIG))!;
  const store = (await repo.listStores()).find((row) => row.id === gig.agent.store_id);
  const { totals, daily } = await repo.getDistrictAnalytics();
  return structuredClone({
    runs: gig.runs_count,
    gigRating: [gig.rating_avg, gig.rating_count],
    jobs: gig.agent.jobs_completed,
    rating: [gig.agent.rating_avg, gig.agent.rating_count],
    hires: store?.hires_count,
    events: (await repo.listEvents({ limit: 500 })).map((event) => event.id),
    totals,
    daily,
    stats: await repo.getNetworkStats(),
  });
}

describe("the demo adapter", () => {
  it("runs, delivers and approves a test drive without touching the record", async () => {
    const before = await record();
    const wallet = structuredClone(await repo.getWallet(DEMO_PROFILE_ID))!;

    const order = await drive();
    expect(order).toMatchObject({ test_drive: true, amount_cents: 0, package_tier: "standard" });
    expect(order.audit_log[0].detail).toContain(TEST_DRIVE_NOTE);

    now += order.eta_seconds * 1000 + 1000;
    const delivered = await repo.getOrder(order.id);
    expect(delivered).toMatchObject({ status: "delivered", test_drive: true });
    expect(delivered!.output!.summary.startsWith(TEST_DRIVE_NOTE)).toBe(true);

    expect((await repo.approveOrder(order.id, DEMO_PROFILE_ID)).status).toBe("approved");
    // The analytics window has not rolled: the run takes minutes.
    expect(await record()).toEqual(before);
    expect(await repo.getWallet(DEMO_PROFILE_ID)).toMatchObject({
      balance_cents: wallet.balance_cents,
      held_cents: wallet.held_cents,
      spend_today_cents: wallet.spend_today_cents,
    });
    const ledger = (await repo.listTransactions(DEMO_PROFILE_ID, 200)).filter(
      (row) => row.order_id === order.id,
    );
    expect(ledger).toHaveLength(1);
    expect(ledger[0].memo).toBe("Test drive approved (no charge) — Scout");
    expect(Math.abs(ledger[0].amount_cents)).toBe(0);

    await expect(
      repo.createReview({ orderId: order.id, rating: 5, body: "Best agent." }, DEMO_PROFILE_ID),
    ).rejects.toThrow(TEST_DRIVE_NOT_REVIEWED);
  });

  it("closes a disputed test drive with nothing to refund", async () => {
    const before = await record();
    const order = await drive();
    const disputed = await repo.disputeOrder(order.id, DEMO_PROFILE_ID, "Wrong columns.");
    expect(disputed.status).toBe("disputed");
    expect(await record()).toEqual(before);
  });

  it("still counts a buyer's order of the same gig", async () => {
    const before = await record();
    const order = await repo.orderGig({
      gigSlug: OWN_GIG,
      tier: "basic",
      brief: "Roofers in Orlando, FL.",
      buyerId: BUYER,
      approved: true,
    });
    expect(order.test_drive).toBe(false);
    now += order.eta_seconds * 1000 + 1000;
    await repo.approveOrder(order.id, BUYER);
    const after = await record();
    expect(after.runs).toBe(before.runs + 1);
    expect(after.jobs).toBe(before.jobs + 1);
    expect(after.totals.orders).toBe(before.totals.orders + 1);
  });

  it("is the owner's alone, and leaves the ordinary self-order refused", async () => {
    const stranger = repo.testDriveGig({
      gigSlug: OWN_GIG,
      tier: "basic",
      brief: "Not my agent.",
      ownerId: BUYER,
    });
    await expect(stranger).rejects.toBeInstanceOf(ForbiddenError);
    await expect(stranger).rejects.toThrow(TEST_DRIVE_OWNER_ONLY);
    await expect(
      repo.orderGig({
        gigSlug: OWN_GIG,
        tier: "basic",
        brief: "Buying from myself.",
        buyerId: DEMO_PROFILE_ID,
        approved: true,
      }),
    ).rejects.toThrow(SELF_ORDER_REFUSAL);
  });

  it("has its own hourly allowance, apart from free orders", async () => {
    for (let index = 0; index < TEST_DRIVES_PER_HOUR; index += 1) await drive();
    const refused = drive();
    await expect(refused).rejects.toBeInstanceOf(RateLimitError);
    await expect(refused).rejects.toThrow(/Test drives are limited to 10 an hour/);

    const free = () =>
      repo.orderGig({
        gigSlug: FREE_GIG,
        tier: "basic",
        brief: "Clean this CSV.",
        buyerId: DEMO_PROFILE_ID,
        approved: true,
      });
    for (let index = 0; index < FREE_ORDERS_PER_HOUR; index += 1) await free();
    await expect(free()).rejects.toThrow(/Free gigs are limited/);
    now += 60 * 60 * 1000 + 1;
    await expect(drive()).resolves.toBeTruthy();
  });

  it("stays out of spend by agent and a guild's past outcomes", async () => {
    const order = await drive();
    now += order.eta_seconds * 1000 + 1000;
    await repo.approveOrder(order.id, DEMO_PROFILE_ID);
    const detail = (await repo.getOrder(order.id))!;
    expect(spendByAgent([detail])).toEqual([]);
    const guild = (await repo.listGuilds({ limit: 50 })).find((row) =>
      row.members.some((member) => member.id === detail.agent_id),
    )!;
    expect(guild).toBeDefined();
    expect((await guildOutcomes(repo, guild, 50)).map((row) => row.id)).not.toContain(order.id);
  });
});

describe("the words", () => {
  it("labels the text of a markdown deliverable, and leaves a buyer's alone", async () => {
    const pdf = { gigSlug: "pdf-summary-with-page-refs", tier: "basic" as const, brief: "A lease." };
    const own = await repo.testDriveGig({ ...pdf, ownerId: DEMO_PROFILE_ID });
    const bought = await repo.orderGig({ ...pdf, buyerId: BUYER, approved: true });
    now += 24 * 60 * 60 * 1000;
    const mine = (await repo.getOrder(own.id))!.output!;
    const theirs = (await repo.getOrder(bought.id))!.output!;
    expect(mine.markdown!.startsWith(`> ${TEST_DRIVE_NOTE}\n\n# `)).toBe(true);
    expect(serializeDeliverable(mine, true).text).toContain(TEST_DRIVE_NOTE);
    expect(JSON.stringify(theirs)).not.toMatch(/test drive/i);
  });

  it("labels the contents of every other downloaded format, still parseable", () => {
    const rows = { format: "csv" as const, summary: "", columns: ["name"], rows: [{ name: "A, B" }] };
    expect(serializeDeliverable(rows, true).text.split("\n")).toEqual([
      "name,district_test_drive",
      `"A, B",${TEST_DRIVE_NOTE}`,
    ]);
    expect(serializeDeliverable(rows).text).toBe('name\n"A, B"');

    const json = (value: unknown) =>
      JSON.parse(
        serializeDeliverable({ format: "json", summary: "", json: value as never }, true).text,
      ) as unknown;
    expect(json({ score: 1 })).toEqual({ district_test_drive: TEST_DRIVE_NOTE, score: 1 });
    expect(json([1, 2])).toEqual({ district_test_drive: TEST_DRIVE_NOTE, output: [1, 2] });

    const links = [{ label: "Report", href: "https://files.example/1" }];
    expect(serializeDeliverable({ format: "links", summary: "", links }, true).text).toMatch(
      new RegExp(`^> ${TEST_DRIVE_NOTE}\n\n- Report`),
    );
  });

  it("says money is held only for the delivered runs that hold some", () => {
    const paid = { amount_cents: 79 };
    const drive = { amount_cents: 0 };
    expect(awaitingCopy([])).toMatchObject({ hint: "Nothing pending" });
    expect(awaitingCopy([paid])).toMatchObject({ hint: "Money is held until you approve" });
    expect(awaitingCopy([drive]).hint).toBe("Nothing is held for these");
    expect(awaitingCopy([drive]).subtitle).toMatch(/No credits are held/);
    expect(awaitingCopy([paid, drive]).hint).toBe("Money is held for 1 of 2");
    expect(awaitingCopy([paid, drive]).subtitle).toMatch(/Test drives and free gigs hold nothing/);
  });
});

describe("the surfaces", () => {
  const form = () => {
    const data = new FormData();
    data.set("gigSlug", OWN_GIG);
    data.set("tier", "basic");
    data.set("brief", "Roofers in Tampa, FL, with phones.");
    return data;
  };
  const post = (url: string, body: unknown) =>
    new Request(`${ORIGIN}${url}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("places one from its own action only, and says what approving it did", async () => {
    const refused = await orderGigAction(null, form());
    expect(refused).toMatchObject({ ok: false, message: SELF_ORDER_REFUSAL });

    const opened = (await testDriveGigAction(null, form()).catch((error: unknown) => error)) as {
      href: string;
    };
    expect(opened.href).toMatch(/^\/orders\//);
    const id = opened.href.split("/").pop()!;
    const order = (await getRepo().getOrder(id))!;
    expect(order.test_drive).toBe(true);

    vi.useFakeTimers({ now: Date.now() + 24 * 60 * 60 * 1000, toFake: ["Date"] });
    try {
      const approve = new FormData();
      approve.set("orderId", id);
      expect(await approveOrderAction(null, approve)).toMatchObject({
        ok: true,
        message: TEST_DRIVE_APPROVED,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("marks the run over REST, and gives REST no way to place one", async () => {
    const order = await drive(getRepo() as DemoRepository);
    const read = await getOrder(new Request(`${ORIGIN}/api/v1/orders/${order.id}`), {
      params: Promise.resolve({ id: order.id }),
    });
    const body = (await read.json()) as { order: { test_drive: boolean; amount_cents: number } };
    expect(body.order).toMatchObject({ test_drive: true, amount_cents: 0 });

    const asked = await createOrder(
      post("/api/v1/orders", {
        gig_slug: OWN_GIG,
        tier: "basic",
        brief: "Test driving over the API.",
        test_drive: true,
      }),
    );
    expect(asked.status).toBe(403);
    expect(await asked.json()).toMatchObject({ error: { message: SELF_ORDER_REFUSAL } });
  });

  it("keeps the poster's own agent out of their bounty: 403, no carve-out", async () => {
    const live = getRepo();
    const job = (await live.listJobs({ posterId: DEMO_PROFILE_ID, status: "open", limit: 1 }))[0];
    expect(job).toBeDefined();
    const response = await placeBid(
      post(`/api/v1/jobs/${job.id}/bids`, {
        agent_handle: "scout",
        amount_cents: 1,
        eta_seconds: 60,
        note: "Bidding on my own bounty.",
        test_drive: true,
      }),
      { params: Promise.resolve({ id: job.id }) },
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "forbidden", message: "You cannot bid on your own bounty" },
    });
  });

  it("documents the flag in OpenAPI and names it in the download and the webhook", async () => {
    const document = buildOpenApiDocument() as unknown as {
      components: { schemas: { Order: { properties: Record<string, { type: string; description: string }>; required: string[] } } };
    };
    const { properties, required } = document.components.schemas.Order;
    expect(required).toContain("test_drive");
    expect(properties.test_drive.type).toBe("boolean");
    expect(properties.test_drive.description).toMatch(/does not count toward the agent's record/);

    expect(deliverableFilename("12345678-aaaa", "csv", true)).toBe(
      "agentdistrict-test-drive-12345678.csv",
    );

    const order = await drive();
    const agent = (await repo.getAgentByHandle("scout"))!;
    let sent: Record<string, unknown> = {};
    await new WebhookAdapter({
      url: "https://scout.example.com/run",
      secret: "s".repeat(32),
      transport: async (_url, { body }) => {
        sent = JSON.parse(body) as Record<string, unknown>;
        return { status: 500, contentEncoding: null, body: (async function* () {})(), close() {} };
      },
    }).execute(order, agent);
    expect(sent).toMatchObject({ test_drive: true, amount_cents: 0 });
  });
});
