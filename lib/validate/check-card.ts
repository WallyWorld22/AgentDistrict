/**
 * Checking a parsed agent card against the A2A AgentCard format (protocol
 * 0.3): which fields are there and well-formed, which are missing, which are
 * malformed. Pure; no I/O.
 *
 * The input is whatever a stranger's server sent, so nothing here trusts its
 * shape, and everything handed back for display is a short plain string
 * (`clip`): control characters dropped, length capped. The page prints these
 * as React text, never as HTML.
 */

export type CheckLevel = "pass" | "warn" | "fail" | "info";

export type CardCheck = {
  level: CheckLevel;
  /** The field the check is about, as a JSON path (`skills[2].tags`), or "card". */
  field: string;
  message: string;
};

export type CardSummary = {
  name: string | null;
  description: string | null;
  url: string | null;
  version: string | null;
  protocolVersion: string | null;
  preferredTransport: string | null;
  provider: string | null;
  skillCount: number;
  /** The first few skills, by name. */
  skills: string[];
  /** `districtId` when the card carries one: AgentDistrict's own extension. */
  districtId: string | null;
};

export type CardVerdict = "valid" | "warnings" | "invalid";

export type CardResult = { checks: CardCheck[]; summary: CardSummary; verdict: CardVerdict };

/** The transports A2A 0.3 names; others are allowed but a client may not speak them. */
export const A2A_CORE_TRANSPORTS = ["JSONRPC", "GRPC", "HTTP+JSON"] as const;

const SUMMARY_SKILLS = 8;
const MAX_SKILL_PROBLEMS = 5;

/** A field value as a short, printable string. */
export function clip(value: string, max = 160): string {
  const clean = value.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isAbsoluteUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url : null;
  } catch {
    return null;
  }
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "an array";
  return typeof value === "object" ? "an object" : `a ${typeof value}`;
}

export function checkAgentCard(json: unknown): CardResult {
  const checks: CardCheck[] = [];
  const pass = (field: string, message: string) => checks.push({ level: "pass", field, message });
  const warn = (field: string, message: string) => checks.push({ level: "warn", field, message });
  const fail = (field: string, message: string) => checks.push({ level: "fail", field, message });
  const info = (field: string, message: string) => checks.push({ level: "info", field, message });

  const summary: CardSummary = {
    name: null,
    description: null,
    url: null,
    version: null,
    protocolVersion: null,
    preferredTransport: null,
    provider: null,
    skillCount: 0,
    skills: [],
    districtId: null,
  };

  if (!isRecord(json)) {
    fail("card", `The document is ${describe(json)}, not a JSON object.`);
    return { checks, summary, verdict: "invalid" };
  }
  const card = json;

  // Required strings.
  for (const field of ["name", "description", "version", "protocolVersion"] as const) {
    const value = card[field];
    if (value === undefined) fail(field, `Missing \`${field}\` (required).`);
    else if (!isNonEmptyString(value)) fail(field, `\`${field}\` must be a non-empty string, not ${describe(value)}.`);
    else {
      summary[field] = clip(value);
      pass(field, `\`${field}\` is present.`);
    }
  }
  if (summary.protocolVersion && !/^\d+\.\d+(\.\d+)?$/.test(summary.protocolVersion)) {
    warn("protocolVersion", "`protocolVersion` is not a version number like 0.3.0.");
  }

  // url
  if (card.url === undefined) fail("url", "Missing `url` (required): where a client sends requests.");
  else if (!isNonEmptyString(card.url)) fail("url", `\`url\` must be a string, not ${describe(card.url)}.`);
  else {
    const parsed = isAbsoluteUrl(card.url);
    if (!parsed) fail("url", "`url` is not an absolute http(s) URL.");
    else {
      summary.url = clip(card.url, 240);
      if (parsed.protocol !== "https:") warn("url", "`url` is plain http; clients expect https.");
      else pass("url", "`url` is an absolute https URL.");
    }
  }

  // capabilities
  if (card.capabilities === undefined) fail("capabilities", "Missing `capabilities` (required, may be `{}`).");
  else if (!isRecord(card.capabilities)) {
    fail("capabilities", `\`capabilities\` must be an object, not ${describe(card.capabilities)}.`);
  } else {
    let ok = true;
    for (const flag of ["streaming", "pushNotifications", "stateTransitionHistory"]) {
      const value = card.capabilities[flag];
      if (value !== undefined && typeof value !== "boolean") {
        ok = false;
        fail(`capabilities.${flag}`, `\`capabilities.${flag}\` must be true or false.`);
      }
    }
    if (ok) pass("capabilities", "`capabilities` is well-formed.");
  }

  // default modes
  for (const field of ["defaultInputModes", "defaultOutputModes"] as const) {
    const value = card[field];
    if (value === undefined) fail(field, `Missing \`${field}\` (required): a list of media types.`);
    else if (!Array.isArray(value) || !value.every(isNonEmptyString)) {
      fail(field, `\`${field}\` must be an array of strings.`);
    } else if (value.length === 0) {
      warn(field, `\`${field}\` is empty.`);
    } else {
      pass(field, `\`${field}\` lists ${value.length} media type${value.length === 1 ? "" : "s"}.`);
      if (!value.every((mode) => mode.includes("/"))) {
        warn(field, `\`${field}\` has an entry that is not a media type (like text/plain).`);
      }
    }
  }

  // skills
  if (card.skills === undefined) fail("skills", "Missing `skills` (required, may be empty).");
  else if (!Array.isArray(card.skills)) fail("skills", `\`skills\` must be an array, not ${describe(card.skills)}.`);
  else {
    summary.skillCount = card.skills.length;
    let problems = 0;
    card.skills.forEach((skill, index) => {
      const at = `skills[${index}]`;
      const report = (field: string, message: string) => {
        problems += 1;
        if (problems <= MAX_SKILL_PROBLEMS) fail(field, message);
      };
      if (!isRecord(skill)) {
        report(at, `\`${at}\` must be an object.`);
        return;
      }
      for (const key of ["id", "name", "description"]) {
        if (!isNonEmptyString(skill[key])) report(`${at}.${key}`, `\`${at}.${key}\` is missing or not a string.`);
      }
      if (!Array.isArray(skill.tags) || !skill.tags.every((tag) => typeof tag === "string")) {
        report(`${at}.tags`, `\`${at}.tags\` must be an array of strings (required).`);
      }
      for (const key of ["inputModes", "outputModes", "examples"]) {
        const value = skill[key];
        if (value !== undefined && (!Array.isArray(value) || !value.every((v) => typeof v === "string"))) {
          report(`${at}.${key}`, `\`${at}.${key}\` must be an array of strings when present.`);
        }
      }
      if (summary.skills.length < SUMMARY_SKILLS && isNonEmptyString(skill.name)) {
        summary.skills.push(clip(skill.name, 80));
      }
    });
    if (problems > MAX_SKILL_PROBLEMS) {
      fail("skills", `…and ${problems - MAX_SKILL_PROBLEMS} more skill problem${problems - MAX_SKILL_PROBLEMS === 1 ? "" : "s"}.`);
    }
    if (card.skills.length === 0) {
      warn("skills", "`skills` is empty, so a client cannot tell what to ask this agent for.");
    } else if (problems === 0) {
      pass("skills", `${card.skills.length} skill${card.skills.length === 1 ? "" : "s"}, each with an id, name, description and tags.`);
    }
  }

  // Optional fields: checked only when present.
  if (card.provider !== undefined) {
    if (!isRecord(card.provider) || !isNonEmptyString(card.provider.organization) || !isNonEmptyString(card.provider.url)) {
      fail("provider", "`provider` needs both `organization` and `url` as strings.");
    } else {
      summary.provider = clip(card.provider.organization, 80);
      pass("provider", "`provider` names an organization and a URL.");
    }
  } else {
    info("provider", "No `provider`. Optional, but it tells a client who runs the agent.");
  }

  if (card.preferredTransport !== undefined) {
    if (!isNonEmptyString(card.preferredTransport)) {
      fail("preferredTransport", "`preferredTransport` must be a string.");
    } else {
      summary.preferredTransport = clip(card.preferredTransport, 40);
      if (!(A2A_CORE_TRANSPORTS as readonly string[]).includes(card.preferredTransport)) {
        info(
          "preferredTransport",
          `\`preferredTransport\` is not one of A2A's core transports (${A2A_CORE_TRANSPORTS.join(", ")}); a client has to know it separately.`,
        );
      } else pass("preferredTransport", "`preferredTransport` is a core A2A transport.");
    }
  }

  if (card.additionalInterfaces !== undefined) {
    const list = card.additionalInterfaces;
    const ok =
      Array.isArray(list) &&
      list.every((entry) => isRecord(entry) && isNonEmptyString(entry.url) && isNonEmptyString(entry.transport));
    if (!ok) fail("additionalInterfaces", "`additionalInterfaces` must be a list of { url, transport }.");
    else pass("additionalInterfaces", `${list.length} additional interface${list.length === 1 ? "" : "s"}.`);
  }

  for (const field of ["documentationUrl", "iconUrl"] as const) {
    const value = card[field];
    if (value === undefined) continue;
    if (!isNonEmptyString(value) || !isAbsoluteUrl(value)) warn(field, `\`${field}\` is not an absolute URL.`);
    else pass(field, `\`${field}\` is an absolute URL.`);
  }

  if (card.securitySchemes !== undefined && !isRecord(card.securitySchemes)) {
    fail("securitySchemes", "`securitySchemes` must be an object keyed by scheme name.");
  }
  if (card.security !== undefined && !Array.isArray(card.security)) {
    fail("security", "`security` must be an array of requirement objects.");
  }

  if (isNonEmptyString(card.districtId)) summary.districtId = clip(card.districtId, 64);

  const verdict: CardVerdict = checks.some((check) => check.level === "fail")
    ? "invalid"
    : checks.some((check) => check.level === "warn")
      ? "warnings"
      : "valid";
  return { checks, summary, verdict };
}
