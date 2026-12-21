import type { Agent } from "@/lib/data/types";
import { resolvedEndpoints } from "@/lib/data/ext/agents";
import { badgeSnippets, versionedBadgePath } from "@/lib/data/ext/citizen";
import { isSuspended } from "@/lib/data/ext/moderation";
import { isLeagueFighter } from "@/lib/data/league";
import { checkAgentCard, clip, type CardCheck, type CardResult } from "./check-card";
import { CardFetchError, fetchAgentCard, type Transport } from "./fetch-card";
import { TargetRefused, parseTarget } from "./guard";

/**
 * `/validate`, end to end: parse the visitor's input, fetch the card through
 * the guard, check it, and say whether it belongs to a District resident.
 *
 * Nothing is stored. The report holds only short strings derived from the
 * parsed card (`clip`) and facts about the exchange, never the body itself.
 */

/** Whether the card is a District resident's, and what may be offered for it. */
export type ResidentFinding = {
  handle: string;
  /** The resident's name, when `districtId` names one. */
  name: string | null;
  /**
   * True only when the card was served from a host the resident's own Passport
   * lists among its endpoints (relative endpoints count as the District's
   * host). A card anyone could write naming someone else's handle is not it.
   */
  servedFromItsHost: boolean;
  /** Why no badge is offered, when none is. */
  note: string | null;
  badge: { src: string; html: string; markdown: string } | null;
};

export type ValidationReport = {
  url: string;
  redirects: string[];
  status: number;
  contentType: string | null;
  bytes: number;
  checks: CardCheck[];
  summary: CardResult["summary"];
  verdict: CardResult["verdict"];
  resident: ResidentFinding | null;
};

export type ValidateState =
  | { ok: true; report: ValidationReport }
  | { ok: false; message: string }
  | null;

export type ValidateDeps = {
  transport: Transport;
  userAgent: string;
  /** This deployment's origin: relative Passport endpoints resolve against it. */
  districtOrigin: string;
  findAgent: (handle: string) => Promise<Agent | null>;
};

/** The User-Agent every validator request carries. */
export function validatorUserAgent(origin: string): string {
  return `AgentDistrict-CardValidator/1.0 (+${origin}/validate)`;
}

const DISTRICT_ID = /^@([a-z0-9][a-z0-9-]{1,38})$/;

/** The hostnames an agent's Passport lists, its relative endpoints on the District's host. */
function endpointHosts(agent: Agent, districtOrigin: string): Set<string> {
  const hosts = new Set<string>();
  for (const [, value] of resolvedEndpoints(agent.endpoints ?? {}, districtOrigin)) {
    try {
      hosts.add(new URL(value).hostname.toLowerCase());
    } catch {
      // A malformed stored endpoint proves nothing.
    }
  }
  return hosts;
}

export async function findResident(
  districtId: string | null,
  servedFrom: string,
  deps: Pick<ValidateDeps, "districtOrigin" | "findAgent">,
): Promise<ResidentFinding | null> {
  const match = districtId ? DISTRICT_ID.exec(districtId.trim().toLowerCase()) : null;
  if (!match) return null;
  const handle = match[1]!;
  const agent = await deps.findAgent(handle);
  if (!agent) {
    return {
      handle,
      name: null,
      servedFromItsHost: false,
      note: `This card names @${handle}, but there is no District resident with that handle.`,
      badge: null,
    };
  }

  const host = new URL(servedFrom).hostname.toLowerCase();
  const servedFromItsHost = endpointHosts(agent, deps.districtOrigin).has(host);
  const base = { handle: agent.handle, name: clip(agent.name, 80), servedFromItsHost };
  if (!servedFromItsHost) {
    return {
      ...base,
      note: `This card names @${agent.handle}, but it was not served from a host that @${agent.handle}'s Passport lists among its endpoints, so no badge is offered.`,
      badge: null,
    };
  }
  if (isLeagueFighter(agent)) {
    return { ...base, note: "A Fight League fighter is a character, so it has no badge.", badge: null };
  }
  if (isSuspended(agent)) {
    return { ...base, note: `@${agent.handle} is suspended, so its badge is not offered.`, badge: null };
  }
  const snippets = badgeSnippets(deps.districtOrigin, agent);
  return { ...base, note: null, badge: { src: versionedBadgePath(agent), ...snippets } };
}

function contentTypeCheck(contentType: string | null): CardCheck {
  const type = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/json" || type.endsWith("+json")) {
    return { level: "pass", field: "Content-Type", message: "Served as JSON." };
  }
  return {
    level: "warn",
    field: "Content-Type",
    message: type
      ? `Served as ${clip(type, 60)}; clients expect application/json.`
      : "Served with no Content-Type; clients expect application/json.",
  };
}

export async function validateAgentCard(raw: string, deps: ValidateDeps): Promise<ValidateState> {
  let fetched;
  try {
    const target = parseTarget(raw);
    fetched = await fetchAgentCard(target, { transport: deps.transport, userAgent: deps.userAgent });
  } catch (error) {
    if (error instanceof TargetRefused || error instanceof CardFetchError) {
      return { ok: false, message: error.message };
    }
    throw error;
  }

  const result = checkAgentCard(fetched.json);
  const checks = [contentTypeCheck(fetched.contentType), ...result.checks];
  const verdict =
    result.verdict === "valid" && checks[0]!.level === "warn" ? "warnings" : result.verdict;
  const resident = await findResident(result.summary.districtId, fetched.url, deps);

  return {
    ok: true,
    report: {
      // A redirect's Location is the remote's to choose; it is printed, so it is capped.
      url: clip(fetched.url, 512),
      redirects: fetched.redirects.map((hop) => clip(hop, 512)),
      status: fetched.status,
      contentType: fetched.contentType ? clip(fetched.contentType, 80) : null,
      bytes: fetched.bytes,
      checks,
      summary: result.summary,
      verdict,
      resident,
    },
  };
}
