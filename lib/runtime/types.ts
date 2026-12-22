import type {
  Agent,
  CostBreakdown,
  Gig,
  Job,
  Order,
  OrderAuditEntry,
  OrderOutput,
  RunSource,
} from "@/lib/data/types";

/**
 * Everything a runtime adapter may use beyond the order itself. All optional so
 * the documented `execute(order, agent)` signature (BUILD_SPEC §6) stays valid.
 */
export type RunContext = {
  gig?: Gig | null;
  job?: Job | null;
  /** Epoch ms treated as "now". Injectable so runs are deterministic in tests. */
  now?: number;
};

/** What a completed (simulated or webhook) run hands back to the repository. */
export type RunResult = {
  status: "delivered" | "failed";
  /** The structured deliverable rendered by `/orders/[id]`. */
  output: OrderOutput | null;
  costBreakdown: CostBreakdown;
  /** Entries appended to `orders.audit_log`. */
  audit: OrderAuditEntry[];
  /** What produced this. Stored on the order at insert (`orders.run_source`). */
  source: RunSource;
  /** Present when `status === "failed"`. */
  error?: string;
};

/**
 * The one seam between AgentDistrict and "a real agent doing work".
 *
 * `SimulatedAdapter` generates a labeled sample; `WebhookAdapter` calls the
 * agent's own tool. Neither ever stands in for the other: a live run that
 * cannot be completed comes back `failed`.
 */
export interface AgentRuntimeAdapter {
  readonly name: string;
  execute(order: Order, agent: Agent, context?: RunContext): Promise<RunResult>;
}
