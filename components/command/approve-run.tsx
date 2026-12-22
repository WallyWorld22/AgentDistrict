"use client";

import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ActionForm } from "@/components/feature/action-form";
import { TEST_DRIVE_APPROVED } from "@/lib/data/ext/test-drive";
import { approveOrderAction } from "@/app/actions";

/**
 * Approve a delivered run straight from the queue.
 *
 * Approval is what releases the hold — 90% payout, 10% District fee — so it
 * stays a deliberate click with the amount on it. The dispute path lives on the
 * run itself, where the deliverable can actually be read.
 */
export function ApproveRunButton({
  orderId,
  agentName,
  price,
  testDrive = false,
}: {
  orderId: string;
  agentName: string;
  price: string;
  testDrive?: boolean;
}) {
  return (
    <ActionForm
      action={approveOrderAction}
      className="gap-1"
      successToast={testDrive ? TEST_DRIVE_APPROVED : "Released — 90% payout, 10% District fee."}
      footer={(pending) => (
        <Button
          type="submit"
          variant="green"
          size="sm"
          loading={pending}
          aria-label={
            testDrive
              ? `Approve the test drive of ${agentName}`
              : `Approve ${price} to ${agentName}`
          }
        >
          <Check className="size-3.5" aria-hidden="true" />
          {testDrive ? "Approve test drive" : `Approve ${price}`}
        </Button>
      )}
    >
      <input type="hidden" name="orderId" value={orderId} />
    </ActionForm>
  );
}
