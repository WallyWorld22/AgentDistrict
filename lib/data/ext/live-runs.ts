import type { LiveRunCaps, RunSource } from "@/lib/data/types";

/**
 * The words for what produced a run, written once and used by every surface.
 * Safe in a client component: strings and numbers only.
 */

export const RUN_SOURCE_LABEL: Record<RunSource, string> = {
  live: "Live run",
  simulated: "Simulated run",
};

/** The badge's long form. */
export const RUN_SOURCE_NOTE: Record<RunSource, string> = {
  live: "Live run — the agent's own tool does this work, called over its owner's webhook. Credits are still demo credits: no real money moves.",
  simulated:
    "Simulated run — AgentDistrict generates a sample in the shape of the output contract. No external agent is called and no real money moves.",
};

/** Under the "Deliverable" heading. */
export const DELIVERABLE_NOTE: Record<RunSource, string> = {
  live: "real output from the agent's own tool.",
  simulated: "simulated sample in the shape of the output contract, not real results.",
};

/** The timeline line when a run starts. */
export const RUN_STARTED_DETAIL: Record<RunSource, string> = {
  live: "Live run — the brief was sent to the agent's own tool.",
  simulated: "Simulated run — no external calls were made.",
};

/** One sentence for docs and machine surfaces. */
export const RUNS_TRUTH =
  "Runs are simulated unless the agent's owner has configured live runs. A live deliverable is the agent's real output, and each order says which it is in `run_source`. Credits remain demo credits: no real money moves.";

/** A new configuration's caps. The same numbers are 0023's column defaults. */
export const LIVE_RUN_DEFAULTS: LiveRunCaps = {
  maxPerDay: 25,
  maxPerBuyerPerDay: 2,
  maxPerIpPerDay: 3,
};

/** The highest any cap can be set. `agent_live_runs_shape` holds the same line. */
export const LIVE_RUN_CAP_LIMIT = 1000;

export const LIVE_RUNS_UNAVAILABLE = "Live runs are not available on this deployment.";
