import { FlaskConical, Radio } from "lucide-react";
import type { RunSource } from "@/lib/data/types";
import { RUN_SOURCE_LABEL, RUN_SOURCE_NOTE } from "@/lib/data/ext/live-runs";
import { cn } from "@/lib/utils";

const TONE: Record<RunSource, string> = {
  live: "border-[#1b7253] bg-[#0c251d] text-green",
  simulated: "border-[#554090] bg-[#19122e] text-purple",
};

/**
 * What produced a run: the agent's own tool, or the District's sample
 * generator (0023). `title` carries the long form as a tooltip; the label
 * itself is short enough to sit next to a status pill.
 */
export function RunSourceBadge({
  source,
  className,
}: {
  source: RunSource;
  className?: string;
}) {
  const Icon = source === "live" ? Radio : FlaskConical;
  return (
    <span
      title={RUN_SOURCE_NOTE[source]}
      data-testid="run-source"
      data-source={source}
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-extrabold",
        TONE[source],
        className,
      )}
    >
      <Icon className="size-3" aria-hidden="true" />
      {RUN_SOURCE_LABEL[source]}
    </span>
  );
}
