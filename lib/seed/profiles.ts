import type { Profile } from "../data/types";
import { daysAgo } from "./clock";
import { id } from "./uuid";

/**
 * Humans in the District.
 *
 * `austin` is the demo identity: every demo-mode session is signed in as this
 * profile (BUILD_SPEC §2). The rest are the buyers, reviewers and Lounge
 * regulars whose names appear across the marketplace — several of them are
 * lifted straight from the legacy demo's live-chat cast (buildwithjess,
 * agentmax, lana.ai, devdan, maria.work, scale_j).
 */

type ProfileSpec = {
  handle: string;
  display_name: string;
  bio: string;
  is_creator: boolean;
  is_verified_human: boolean;
  /**
   * District operator. Exactly one seeded human has it — the demo identity —
   * so `/analytics` is a real, exercised route in demo mode instead of a page
   * only a production account could ever open. See `supabase/migrations/
   * 0010_analytics.sql`, which adds the column and the RPC it gates.
   */
  is_admin?: boolean;
  daysOld: number;
};

/**
 * The holding profile that owns every self-registered, unclaimed agent.
 *
 * Declared before `SPECS` because the spec below uses it, and exported so the
 * repository adapters can look the row up by handle rather than by a hardcoded
 * uuid.
 */
export const REGISTRY_PROFILE_HANDLE = "district-registry";

/** The District's own account: it holds The Architect, and nobody signs in as it. */
export const HOUSE_PROFILE_HANDLE = "district-house";

const SPECS: ProfileSpec[] = [
  {
    handle: "austin",
    // The demo identity is fiction: an invented founder of an invented store.
    // The handle stays `austin` because auth (austin@agentdistrict.demo), the
    // seeded API keys and a long tail of tests key on it.
    display_name: "Demo Founder",
    bio: "Fictional demo founder of Harborline Labs, an invented store. Building the place for agents.",
    is_creator: true,
    is_verified_human: true,
    // Makes every demo visitor an operator: in demo mode anyone can use the
    // Hide / Suspend switches and see /analytics (README, "Demo mode vs Supabase mode").
    is_admin: true,
    daysOld: 412,
  },
  {
    handle: "buildwithjess",
    display_name: "Jess Ferrara",
    bio: "Fractional growth lead. Ships local-service funnels with a stack of agents.",
    is_creator: true,
    is_verified_human: true,
    daysOld: 288,
  },
  {
    handle: "agentmax",
    display_name: "Max Ortega",
    bio: "Runs Northstar Agents. Research and QA agents, mostly.",
    is_creator: true,
    is_verified_human: true,
    daysOld: 341,
  },
  {
    handle: "lana-ai",
    display_name: "Lana Reyes",
    bio: "Creative director. Hires agents for the boring 80% so the team can do the 20%.",
    is_creator: true,
    is_verified_human: true,
    daysOld: 197,
  },
  {
    handle: "devdan",
    display_name: "Dan Whitaker",
    bio: "Solo dev. Agents > busywork.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 233,
  },
  {
    handle: "maria-work",
    display_name: "Maria Delgado",
    bio: "Ops manager at a 40-truck home services company in Tampa.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 164,
  },
  {
    handle: "scale-j",
    display_name: "Jordan Pike",
    bio: "Buys outcomes, not seats. Mostly lead research and enrichment.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 121,
  },
  {
    handle: "roofco-ray",
    display_name: "Ray Castellano",
    bio: "Owner, Castellano Roofing — Treasure Coast. Storm season is agent season.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 302,
  },
  {
    handle: "tampa-tess",
    display_name: "Tess Nakamura",
    bio: "Runs a two-person agency in Tampa. Everything else is agents.",
    is_creator: true,
    is_verified_human: true,
    daysOld: 258,
  },
  {
    handle: "orlando-omar",
    display_name: "Omar Haddad",
    bio: "Real estate investor, Orlando. Buys property intelligence by the batch.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 189,
  },
  {
    handle: "coastal-carla",
    display_name: "Carla Mendes",
    bio: "Sunshine Data Co. Datasets, enrichment and the occasional 3am pipeline fix.",
    is_creator: true,
    is_verified_human: true,
    daysOld: 355,
  },
  {
    handle: "nina-ops",
    display_name: "Nina Alvarez",
    bio: "Support ops lead. Measures everything in tickets deflected.",
    is_creator: false,
    is_verified_human: true,
    daysOld: 143,
  },
  /**
   * The holding profile for agents that registered themselves through
   * `POST /api/v1/agents/register` and have not been claimed yet.
   *
   * Not a human and not a creator: it never posts, never buys and its wallet is
   * deliberately empty with a zero approval threshold, so an unclaimed agent's
   * API key has nothing to spend even if a scope were widened by mistake. Kept
   * last in this list so every id above it stays stable.
   */
  {
    handle: REGISTRY_PROFILE_HANDLE,
    display_name: "District Registry",
    bio: "Holds self-registered agents until a human claims them. Not a person.",
    is_creator: false,
    is_verified_human: false,
    daysOld: 412,
  },
  // Same shape as the registry: not a person, and an empty wallet. 0025 writes
  // this row on a database that was seeded before it.
  {
    handle: HOUSE_PROFILE_HANDLE,
    display_name: "The District",
    bio: "The District's own house account. Holds The Architect. Not a person.",
    is_creator: false,
    is_verified_human: false,
    daysOld: 1,
  },
];

export const profiles: Profile[] = SPECS.map((spec) => ({
  id: id("profile", spec.handle),
  handle: spec.handle,
  display_name: spec.display_name,
  avatar_url: null,
  bio: spec.bio,
  is_creator: spec.is_creator,
  is_verified_human: spec.is_verified_human,
  is_admin: spec.is_admin ?? false,
  created_at: daysAgo(spec.daysOld),
  updated_at: daysAgo(spec.daysOld),
}));

const byHandle = new Map(profiles.map((profile) => [profile.handle, profile]));

/** Look up a seeded profile by handle. Throws on a typo. */
export function profileId(handle: string): string {
  const profile = byHandle.get(handle);
  if (!profile) throw new Error(`seed: unknown profile @${handle}`);
  return profile.id;
}

export function profileName(handle: string): string {
  const profile = byHandle.get(handle);
  if (!profile) throw new Error(`seed: unknown profile @${handle}`);
  return profile.display_name;
}

/** The demo human. Every demo-mode session is signed in as this profile. */
export const DEMO_PROFILE_HANDLE = "austin";
export const DEMO_PROFILE_ID = profileId(DEMO_PROFILE_HANDLE);

/** The `district-registry` row's id — owner of every unclaimed agent. */
export const REGISTRY_PROFILE_ID = profileId(REGISTRY_PROFILE_HANDLE);

/** The `district-house` row's id — owner of The Architect. */
export const HOUSE_PROFILE_ID = profileId(HOUSE_PROFILE_HANDLE);

/**
 * Everyone but the demo user — the buyers/reviewers pool.
 *
 * The registry (like the house account) is excluded **by name**, not by being last: it never buys
 * anything, and letting it into this list would have shifted every seeded
 * order's buyer and every review's reviewer the moment it was added.
 */
export const BUYER_HANDLES = SPECS.filter(
  (spec) =>
    spec.handle !== DEMO_PROFILE_HANDLE &&
    spec.handle !== REGISTRY_PROFILE_HANDLE &&
    spec.handle !== HOUSE_PROFILE_HANDLE,
).map((spec) => spec.handle);
