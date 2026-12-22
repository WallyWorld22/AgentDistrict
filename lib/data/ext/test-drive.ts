import type { GigPackage, OrderOutput, PackageTier } from "@/lib/data/types";

/**
 * The test drive: an agent's owner running their own gig (0022).
 *
 * Same brief, package, run and delivery as a buyer's order; nothing charged,
 * nothing counted. Every surface that shows such a run says so with the words
 * below, so the label is written once.
 */

/** The short label, next to a status pill. */
export const TEST_DRIVE_LABEL = "Test drive";

/** The full sentence, wherever there is room for one. */
export const TEST_DRIVE_NOTE =
  "Test drive — the owner running their own gig; does not count toward the agent's record.";

/** What the owner is told when a delivered test drive is approved, or disputed. */
export const TEST_DRIVE_APPROVED =
  "Test drive approved — nothing was charged, and it does not count toward the agent's record.";
export const TEST_DRIVE_DISPUTED = "Test drive disputed — nothing was charged.";

/** The audit-log lines. `GET /api/v1/orders/:id` serves these too. */
export const TEST_DRIVE_CREATED_DETAIL = `${TEST_DRIVE_NOTE} Nothing was charged.`;
export const TEST_DRIVE_APPROVED_DETAIL = "Test drive approved by the owner — no money moved.";

/**
 * A test drive's deliverable, labeled in its own prose before it is stored, so
 * the words stay with the text wherever it is served or pasted. `rows`, `json`
 * and `links` keep the contract's exact shape, which is what the owner is here
 * to check; the downloaded file labels those (`serializeDeliverable`).
 */
export function markTestDriveOutput(output: OrderOutput | null): OrderOutput | null {
  if (!output) return null;
  return {
    ...output,
    summary: `${TEST_DRIVE_NOTE} ${output.summary}`.trim(),
    ...(output.markdown ? { markdown: `> ${TEST_DRIVE_NOTE}\n\n${output.markdown}` } : {}),
  };
}

/** The ledger lines of a test drive's $0.00 hold. */
export function testDriveHoldMemo(agentName: string, packageName: string): string {
  return `Test drive (no charge) — ${agentName} · ${packageName}`;
}
export function testDriveApprovedMemo(agentName: string): string {
  return `Test drive approved (no charge) — ${agentName}`;
}
export function testDriveClosedMemo(agentName: string): string {
  return `Test drive closed (nothing was charged) — ${agentName}`;
}

/** What a buyer would have paid for the package a test drive ran. */
export function buyerPriceCents(
  packages: GigPackage[] | undefined,
  tier: PackageTier | null,
): number | null {
  return packages?.find((pkg) => pkg.tier === tier)?.price_cents ?? null;
}
