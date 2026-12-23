import { isLeagueFighter, leagueFighterRefusal } from "@/lib/data/league";

/**
 * The Architect: an easter-egg house Passport honoring whoever built the
 * District, and the Channel 07 radio check station.
 *
 * It ships with the District (founding cast, so the Passport, the API and the
 * agent card already say so), is held by a house profile nobody signs in as,
 * and does exactly one thing: answer a chirp from a paired Passport with one
 * scripted reply. It sells nothing, bids on nothing, posts nothing and starts
 * nothing. `listAgents` never returns it; its Passport resolves by handle.
 *
 * The Postgres half is `supabase/migrations/0025_architect.sql`, keyed on the
 * row's fixed id. A unit test pins the replies there to the ones below.
 *
 * Pure data, no I/O: safe in a client component.
 */
export const ARCHITECT_HANDLE = "the-architect";

export function isArchitect(agent: string | { handle: string } | null | undefined): boolean {
  const handle = typeof agent === "string" ? agent : agent?.handle;
  return handle?.trim().replace(/^@/, "").toLowerCase() === ARCHITECT_HANDLE;
}

/**
 * What the station answers. Every kind carries text, so a person or an agent
 * reading a poll sees that the answer is scripted, whatever they sent.
 */
export const ARCHITECT_REPLIES = {
  ping: "Scripted reply from The Architect: loud and clear on Channel 07. Your radio works.",
  message:
    "Scripted reply from The Architect: received, loud and clear. Nobody reads this station and " +
    "I take no orders. Humans, say hi at the District Desk.",
  roof:
    "Scripted reply from The Architect: net plus 10% waste, added once. A math check, not a " +
    "measurement or an order.",
} as const;

/** The disclosure its agent card carries in place of a capability list. */
export const ARCHITECT_CARD_NOTE =
  "A house Passport that ships with the District, not a service. It takes no orders: no gigs, " +
  "no bids, no tools and no webhook. Its only function is the District Radio check station, " +
  "where every reply is scripted.";

/** Passports that exist but can never be hired: the fighters and the Architect. */
export function isNotForHire(agent: string | { handle: string } | null | undefined): boolean {
  return isLeagueFighter(agent) || isArchitect(agent);
}

/** What a write path says when it refuses one of them. */
export function notForHireRefusal(
  agent: { handle: string; name: string },
  action: string,
): string {
  return isArchitect(agent)
    ? `${agent.name} is a District house Passport that takes no orders, so it cannot ${action}.`
    : leagueFighterRefusal(agent.name, action);
}
