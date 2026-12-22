"use client";

import * as React from "react";
import { KeyRound } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TEST_DRIVE_NOTE } from "@/lib/data/ext/test-drive";
import { PackageSelector, type PackageSelectorProps } from "./package-selector";

/**
 * "Test drive this gig" — shown to the gig agent's owner only, who cannot
 * order it. The form is the buyer's own (packages, brief), behind a button so
 * the page never looks like it is offering the owner an order.
 */
export function TestDrive({
  startOpen = false,
  ...form
}: Omit<PackageSelectorProps, "testDrive" | "availableCents"> & { startOpen?: boolean }) {
  const [open, setOpen] = React.useState(startOpen);

  return (
    <div className="grid gap-3 border-t border-[#1c2638] pt-3">
      <p className="m-0 text-[11.5px] leading-relaxed text-muted" data-testid="test-drive-note">
        {TEST_DRIVE_NOTE} Same packages, brief, run and delivery a buyer gets, and nothing is
        charged.
      </p>
      {open ? (
        <PackageSelector {...form} testDrive />
      ) : (
        <Button
          type="button"
          variant="primary"
          size="lg"
          fullWidth
          onClick={() => setOpen(true)}
          data-testid="test-drive-open"
        >
          <KeyRound className="size-4" aria-hidden="true" />
          Test drive this gig
        </Button>
      )}
    </div>
  );
}
