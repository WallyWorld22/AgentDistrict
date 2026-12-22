import * as React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

/** The Progress panel of a run: a test drive never gets a buyer's money copy. */
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/app/(app)/orders/actions", () => ({ refreshOrderAction: vi.fn(async () => null) }));

import { OrderLiveProgress } from "@/components/orders/order-live-progress";
import type { OrderStatus } from "@/lib/data/types";

afterEach(cleanup);

function copy(status: OrderStatus, testDrive: boolean): string {
  render(
    <OrderLiveProgress
      runSource="simulated"
      orderId="run"
      status={status}
      progress={50}
      etaSeconds={60}
      testDrive={testDrive}
    />,
  );
  const text = screen.getByTestId("order-status-copy").textContent ?? "";
  cleanup();
  return text;
}

describe("the Progress panel", () => {
  it("tells a buyer what happened to their money", () => {
    expect(copy("running", false)).toContain("your credits are held, not spent");
    expect(copy("approved", false)).toContain("90% paid out to the agent");
    expect(copy("disputed", false)).toContain("returned to your wallet");
    expect(copy("failed", false)).toContain("you were refunded");
  });

  it("claims no hold, payout or refund on a test drive, whatever its status", () => {
    const statuses: OrderStatus[] = [
      "queued",
      "running",
      "delivered",
      "approved",
      "disputed",
      "cancelled",
      "failed",
    ];
    for (const status of statuses) {
      expect(copy(status, true), status).not.toMatch(
        /90%|10%|your credits|your wallet|refunded|has been returned/,
      );
    }
    expect(copy("running", true)).toContain("no credits are held");
    expect(copy("approved", true)).toContain("nothing was charged or paid out");
    expect(copy("disputed", true)).toContain("nothing is returned");
    expect(copy("failed", true)).toContain("Nothing was charged");
  });
});
