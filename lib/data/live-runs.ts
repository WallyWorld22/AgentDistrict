import { createHmac, randomBytes } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";
import { LIVE_RUN_CAP_LIMIT } from "./ext/live-runs";
import { ConflictError, RateLimitError, ValidationError, type DistrictError } from "./errors";
import type { LiveRunCaps, SaveLiveRunsInput } from "./types";
import { parseLiveRunUrl } from "@/lib/runtime/webhook";
import { TargetRefused } from "@/lib/validate/guard";

/**
 * The rules around a live run (0023): what the owner may set, who the caller
 * is, and the words a refused order gets. The counting itself happens in
 * `reserve_live_run()`, with the row locked.
 */

export const LIVE_RUNS_PAUSED =
  "Live runs are paused by this agent's owner, so it is not taking orders right now. Nothing was ordered.";
export const LIVE_RUNS_OFF =
  "This agent runs on its owner's own tool, and live runs are switched off on the District right now. Nothing was ordered.";

/** Refuse settings the database would refuse, in words the owner can act on. */
export function assertLiveRunSettings(input: SaveLiveRunsInput): string {
  const caps: Array<[keyof LiveRunCaps, string]> = [
    ["maxPerDay", "Runs per day"],
    ["maxPerBuyerPerDay", "Runs per buyer per day"],
    ["maxPerIpPerDay", "Runs per address per day"],
  ];
  for (const [key, label] of caps) {
    const value = input[key];
    if (!Number.isInteger(value) || value < 1 || value > LIVE_RUN_CAP_LIMIT) {
      throw new ValidationError(
        `${label} must be a whole number from 1 to ${LIVE_RUN_CAP_LIMIT}. To allow none, pause live runs.`,
      );
    }
  }
  try {
    return parseLiveRunUrl(input.webhookUrl).toString();
  } catch (error) {
    if (error instanceof TargetRefused) throw new ValidationError(error.message);
    throw error;
  }
}

/** 256 random bits. Generated here, never typed, so it is never a weak one. */
export function generateDispatchSecret(): string {
  return `adlr_${randomBytes(32).toString("hex")}`;
}

/**
 * The address one household or server is counted as. An IPv6 customer holds at
 * least a /64 and can take a new address from it for every order, so the /64
 * is what is counted.
 */
export function callerNetwork(ip: string): string {
  const bare = ip.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  const v4 = mapped ? mapped[1]! : bare;
  if (isIPv4(v4)) return v4;
  if (!isIPv6(bare)) return "unknown";
  const [head = "", tail] = bare.split("::");
  const left = head ? head.split(":") : [];
  const right = tail ? tail.split(":") : [];
  const groups =
    tail === undefined
      ? left
      : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}

/** What the ledger stores in place of the address. `key` is a server secret. */
export function hashCaller(ip: string, key: string): string {
  return createHmac("sha256", key).update(`live-run-caller:${callerNetwork(ip)}`).digest("hex");
}

function secondsToUtcMidnight(nowMs: number): number {
  const next = new Date(nowMs);
  next.setUTCHours(24, 0, 0, 0);
  return Math.max(1, Math.ceil((next.getTime() - nowMs) / 1000));
}

/** `reserve_live_run()`'s refusal as the buyer reads it, or null if it is not one. */
export function liveRunRefusal(message: string, nowMs: number): DistrictError | null {
  if (/live runs: paused/.test(message)) return new ConflictError(LIVE_RUNS_PAUSED);
  const quota = /live run quota: (agent|buyer|address) (\d+)/.exec(message);
  if (!quota) return null;
  const cap = `${quota[2]} live ${quota[2] === "1" ? "run" : "runs"} a day`;
  const rule = {
    agent: `this agent's owner allows ${cap} in total`,
    buyer: `this agent's owner allows ${cap} per buyer`,
    address: `this agent's owner allows ${cap} per network address`,
  }[quota[1] as "agent" | "buyer" | "address"];
  return new RateLimitError(
    `Live run quota reached for today: ${rule}. Nothing was ordered. It resets at midnight UTC.`,
    secondsToUtcMidnight(nowMs),
  );
}
