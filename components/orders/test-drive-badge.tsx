import { KeyRound } from "lucide-react";
import { TEST_DRIVE_LABEL, TEST_DRIVE_NOTE } from "@/lib/data/ext/test-drive";
import { cn } from "@/lib/utils";

/** The label a test drive wears wherever the run is listed or shown. */
export function TestDriveBadge({ className }: { className?: string }) {
  return (
    <span
      title={TEST_DRIVE_NOTE}
      data-testid="test-drive-badge"
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full border border-[#6b5520] bg-[#241c0b] px-2 py-0.5 text-[10px] font-extrabold text-yellow",
        className,
      )}
    >
      <KeyRound className="size-3" aria-hidden="true" />
      {TEST_DRIVE_LABEL}
    </span>
  );
}
