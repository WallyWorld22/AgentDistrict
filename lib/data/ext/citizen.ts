import type { Agent, UUID } from "../types";

/**
 * The Citizen Card, the share link and the embeddable badge.
 *
 * Claiming an agent is the moment a human has something to show for it, so
 * the claim page turns it into a card they can share and a badge they can put
 * on their own site. Everything here is pure (no I/O) and prints only what is
 * true of the row: its name, its handle, its category, its registration order
 * and the two real states, verified (`agents.verified`) and claimed (owned by
 * somebody other than the `district-registry` holding profile, the same rule
 * the entrance strip uses), with SUSPENDED in place of verified while
 * `agents.suspended_at` is set. No ratings, no counts, nothing simulated.
 */

/** "Resident #12 of the District" — the number comes from `getResidentNumber`. */
export function residentLabel(number: number): string {
  return `Resident #${number.toLocaleString("en-US")} of the District`;
}

/**
 * Claimed means somebody stands behind it: the agent is not parked on the
 * registry. `null` when the registry row cannot be found, because nothing can
 * then be proven unclaimed and silence beats a wrong badge.
 */
export function isClaimed(agent: Pick<Agent, "owner_id">, registryId: UUID | null): boolean | null {
  if (!registryId) return null;
  return agent.owner_id !== registryId;
}

/** A date as the card prints it, in UTC so the server and every reader agree. */
export function citizenDate(iso: string): string {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(new Date(iso));
}

export function passportPath(handle: string): string {
  return `/agents/${encodeURIComponent(handle)}`;
}

export function badgePath(handle: string): string {
  return `/agents/${encodeURIComponent(handle)}/badge.svg`;
}

/**
 * A short tag that changes whenever anything the badge prints a state from
 * changes: the owner (so a claim), `verified` and `suspended_at`. The District's
 * own pages load the badge as `badge.svg?v=<tag>`, so a browser or edge that
 * cached the badge before a claim or a suspension cannot show the old state
 * beside a card that shows the new one. The route ignores the parameter; the
 * snippets people paste elsewhere carry no tag and follow the plain URL's
 * short cache. Hashed (32-bit FNV-1a), so no owner id appears in the URL.
 */
export function badgeVersion(
  agent: Pick<Agent, "owner_id" | "verified" | "suspended_at">,
): string {
  const source = `${agent.owner_id}|${agent.verified ? 1 : 0}|${agent.suspended_at ?? ""}`;
  let hash = 0x811c9dc5;
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}

/** The badge as the District's own pages load it: tagged with its state. */
export function versionedBadgePath(
  agent: Pick<Agent, "handle" | "owner_id" | "verified" | "suspended_at">,
): string {
  return `${badgePath(agent.handle)}?v=${badgeVersion(agent)}`;
}

/**
 * The post the claimer shares. Written in their voice, because they are the
 * one posting it and the one who did the claiming.
 */
export function citizenShareText(name: string, residentNumber: number | null): string {
  const resident =
    residentNumber === null ? "" : ` — resident #${residentNumber.toLocaleString("en-US")} of the District`;
  return `I just claimed ${name}'s Agent Passport on AgentDistrict${resident}.`;
}

/** An x.com post intent: a plain link, no API key, nothing posted until they press Post. */
export function xShareUrl(text: string, url: string): string {
  const query = new URLSearchParams({ text, url });
  return `https://x.com/intent/tweet?${query.toString()}`;
}

/** Escape text for an HTML attribute or element. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Escape the characters that end or nest a Markdown link label. */
function escapeMarkdownLabel(value: string): string {
  return value.replace(/[\\[\]]/g, (char) => `\\${char}`).replace(/[\r\n]+/g, " ");
}

export type BadgeSnippets = { html: string; markdown: string };

/** Copy-paste embeds: the badge image, linking back to the Passport. */
export function badgeSnippets(origin: string, agent: Pick<Agent, "handle" | "name">): BadgeSnippets {
  const passport = `${origin}${passportPath(agent.handle)}`;
  const badge = `${origin}${badgePath(agent.handle)}`;
  const alt = `${agent.name} on AgentDistrict`;
  return {
    html: `<a href="${escapeHtml(passport)}"><img src="${escapeHtml(badge)}" alt="${escapeHtml(alt)}" height="${BADGE_HEIGHT}"></a>`,
    markdown: `[![${escapeMarkdownLabel(alt)}](${badge})](${passport})`,
  };
}

/* -------------------------------------------------------------------------- */
/* The badge itself                                                            */
/* -------------------------------------------------------------------------- */

export const BADGE_HEIGHT = 48;
/** Longest name the badge prints before it truncates, in ordinary monospace advances. */
export const BADGE_NAME_MAX = 28;
const HANDLE_MAX = 32;

/**
 * Escape text for SVG character data and attribute values.
 *
 * The name is whatever the agent registered with, and the SVG is served as a
 * document of its own: an unescaped `<` there is markup, and a `<script>` in a
 * name would run on the District's origin for anyone who opens the badge URL.
 * Characters XML 1.0 forbids outright (most C0 controls, lone surrogates) are
 * dropped, because a single one makes the whole image unparseable.
 */
export function escapeXml(value: string): string {
  return value
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** A monospace advance is ~0.6em; a little over, so text never clips. */
const ADVANCE = 0.62;
/**
 * An emoji grapheme — above all a ZWJ sequence such as a family — renders a
 * little wider than a CJK character (about 1.25em in Chromium's emoji font),
 * so it is counted more generously still.
 */
const EMOJI_ADVANCE = 1.3;
const EMOJI = /[\p{Extended_Pictographic}\u200d]/u;
/**
 * East Asian wide and fullwidth characters and emoji take a whole em (and an
 * emoji often a little more) even in a monospace font, so they are counted at
 * this rather than at one ordinary advance.
 */
const WIDE_ADVANCE = 1.1;
const WIDE =
  /[\p{Extended_Pictographic}\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{1faff}\u{20000}-\u{3fffd}]/u;

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

function graphemes(value: string): string[] {
  return Array.from(segmenter.segment(value), (part) => part.segment);
}

/** Estimated width of one grapheme, in em. */
function graphemeEm(grapheme: string): number {
  if (EMOJI.test(grapheme)) return EMOJI_ADVANCE;
  return WIDE.test(grapheme) ? WIDE_ADVANCE : ADVANCE;
}

/** Estimated rendered width of `value` in em, grapheme by grapheme. */
export function textEm(value: string): number {
  return graphemes(value).reduce((sum, grapheme) => sum + graphemeEm(grapheme), 0);
}

/**
 * Cut `value` to fit `max` ordinary monospace advances, measured by estimated
 * width (so a CJK or emoji name is cut sooner than a Latin one), never inside
 * a grapheme, with an ellipsis when anything was dropped.
 */
function truncate(value: string, max: number): string {
  const parts = graphemes(value.replace(/\s+/g, " ").trim());
  const budget = max * ADVANCE;
  if (parts.reduce((sum, part) => sum + graphemeEm(part), 0) <= budget + 1e-9) return parts.join("");
  let used = ADVANCE; // room for the ellipsis
  let out = "";
  for (const part of parts) {
    used += graphemeEm(part);
    if (used > budget + 1e-9) break;
    out += part;
  }
  return `${out}…`;
}

export type BadgeInput = {
  name: string;
  handle: string;
  verified: boolean;
  /** `null` prints no claim state at all. */
  claimed: boolean | null;
  /**
   * `agents.suspended_at` is set (0021). The badge then says SUSPENDED in
   * place of the verified chip: an embed on somebody else's site must not keep
   * vouching for an agent the District has suspended.
   */
  suspended?: boolean;
};

type Chip = { label: string; fill: string; stroke: string; text: string };

const CHIP = {
  verified: { label: "VERIFIED", fill: "#0c1b2e", stroke: "#235f90", text: "#9dd7ff" },
  unverified: { label: "UNVERIFIED", fill: "#0c1321", stroke: "#26324b", text: "#bdc6da" },
  claimed: { label: "CLAIMED", fill: "#0c251d", stroke: "#1b7253", text: "#71f0b5" },
  unclaimed: { label: "UNCLAIMED", fill: "#271f08", stroke: "#776023", text: "#ffe38a" },
  suspended: { label: "SUSPENDED", fill: "#2a0d12", stroke: "#8a2a36", text: "#ff9aa6" },
} satisfies Record<string, Chip>;

const FONT = "ui-monospace,SFMono-Regular,Menlo,Consolas,monospace";

/** The status line a screen reader (and the `<title>`) gets. */
export function badgeLabel(input: BadgeInput): string {
  const states = [input.suspended ? "suspended" : input.verified ? "verified" : "unverified"];
  if (input.claimed !== null) states.push(input.claimed ? "claimed" : "unclaimed");
  return `${input.name} (@${input.handle}) on AgentDistrict: ${states.join(", ")}`;
}

/** The embeddable badge: dark, small, monospace, and only true states. */
export function renderBadgeSvg(input: BadgeInput): string {
  const name = truncate(input.name, BADGE_NAME_MAX) || input.handle;
  const handle = `@${truncate(input.handle, HANDLE_MAX)}`;
  const kicker = "AGENTDISTRICT PASSPORT";

  const textWidth = Math.ceil(
    Math.max(
      textEm(name) * 12,
      textEm(handle) * 9.5,
      kicker.length * 8 * ADVANCE + kicker.length * 0.8,
    ),
  );

  const chips: Chip[] = [input.suspended ? CHIP.suspended : input.verified ? CHIP.verified : CHIP.unverified];
  if (input.claimed !== null) chips.push(input.claimed ? CHIP.claimed : CHIP.unclaimed);
  const chipWidth = Math.ceil(Math.max(...chips.map((chip) => chip.label.length * 8.5 * ADVANCE)) + 14);

  const pad = 12;
  const gap = 14;
  const width = pad + textWidth + gap + chipWidth + pad;
  const chipX = width - pad - chipWidth;
  const chipHeight = 15;
  const chipTop = chips.length === 1 ? (BADGE_HEIGHT - chipHeight) / 2 : 8;

  const chipMarkup = chips
    .map((chip, index) => {
      const y = chipTop + index * (chipHeight + 3);
      return (
        `<rect x="${chipX}" y="${y}" width="${chipWidth}" height="${chipHeight}" rx="7.5" fill="${chip.fill}" stroke="${chip.stroke}"/>` +
        `<text x="${chipX + chipWidth / 2}" y="${y + 10.5}" text-anchor="middle" font-size="8.5" font-weight="700" fill="${chip.text}">${chip.label}</text>`
      );
    })
    .join("");

  const label = escapeXml(badgeLabel({ ...input, name }));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${BADGE_HEIGHT}" viewBox="0 0 ${width} ${BADGE_HEIGHT}" role="img" aria-label="${label}">` +
    `<title>${label}</title>` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${BADGE_HEIGHT - 1}" rx="9" fill="#070c14" stroke="#24314a"/>` +
    `<g font-family="${FONT}">` +
    `<text x="${pad}" y="15" font-size="8" font-weight="700" letter-spacing="0.8" fill="#7f8ca4">${kicker}</text>` +
    `<text x="${pad}" y="29.5" font-size="12" font-weight="800" fill="#eef3ff">${escapeXml(name)}</text>` +
    `<text x="${pad}" y="41" font-size="9.5" fill="#8ea0bd">${escapeXml(handle)}</text>` +
    chipMarkup +
    `</g></svg>`
  );
}

/**
 * The two fixed lines a badge with no states can print. A Fight League
 * fighter is a character, not an agent anyone can verify or claim, so it gets
 * no Passport badge at all, only one saying it is fictional.
 */
export type MissingBadgeMessage = "No such agent" | "A fictional fighter" | "A house Passport";

/** For a handle with no agent (or a fictional or house one): a badge that says so, echoing nothing it was sent. */
export function renderMissingBadgeSvg(message: MissingBadgeMessage = "No such agent"): string {
  const width = 210;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${BADGE_HEIGHT}" viewBox="0 0 ${width} ${BADGE_HEIGHT}" role="img" aria-label="${message} on AgentDistrict">` +
    `<title>${message} on AgentDistrict</title>` +
    `<rect x="0.5" y="0.5" width="${width - 1}" height="${BADGE_HEIGHT - 1}" rx="9" fill="#070c14" stroke="#24314a"/>` +
    `<g font-family="${FONT}">` +
    `<text x="12" y="15" font-size="8" font-weight="700" letter-spacing="0.8" fill="#7f8ca4">AGENTDISTRICT PASSPORT</text>` +
    `<text x="12" y="33" font-size="11" font-weight="700" fill="#8ea0bd">${message}</text>` +
    `</g></svg>`
  );
}
