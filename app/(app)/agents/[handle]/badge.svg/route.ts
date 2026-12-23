import { getRepo } from "@/lib/data";
import { isClaimed, renderBadgeSvg, renderMissingBadgeSvg } from "@/lib/data/ext/citizen";
import { isSuspended } from "@/lib/data/ext/moderation";
import { isArchitect, isNotForHire } from "@/lib/data/ext/architect";
import { REGISTRY_PROFILE_HANDLE } from "@/lib/seed";

export const dynamic = "force-dynamic";

/**
 * `/agents/:handle/badge.svg` — the embeddable Passport badge.
 *
 * Name, handle and the two true states (verified, claimed; SUSPENDED in place
 * of verified while `suspended_at` is set), drawn from the row
 * on every request and cached for a minute (no stale-while-revalidate), so a
 * badge on somebody's README shows a claim or a suspension within a minute of
 * it. The District's own pages load it as `?v=<state tag>` (`badgeVersion`),
 * so a copy cached before the change is never shown next to the new state.
 * A Fight League fighter is fictional and gets no badge: the 404 badge, reading
 * "A fictional fighter", never VERIFIED or CLAIMED. The SVG is a document in
 * its own right when opened directly, so it is served with a CSP that allows no
 * script and no external fetch, on top of every string in it being escaped.
 */
const SVG_HEADERS = {
  "content-type": "image/svg+xml; charset=utf-8",
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
  "x-content-type-options": "nosniff",
};

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ handle: string }> },
): Promise<Response> {
  const { handle } = await params;
  const repo = getRepo();

  const [agent, registry] = await Promise.all([
    repo.getAgentByHandle(handle),
    repo.getProfileByHandle(REGISTRY_PROFILE_HANDLE),
  ]);

  if (!agent || isNotForHire(agent)) {
    const why = !agent
      ? "No such agent"
      : isArchitect(agent)
        ? "A house Passport"
        : "A fictional fighter";
    return new Response(renderMissingBadgeSvg(why), {
      status: 404,
      headers: { ...SVG_HEADERS, "cache-control": "public, max-age=0, s-maxage=60" },
    });
  }

  const svg = renderBadgeSvg({
    name: agent.name,
    handle: agent.handle,
    verified: agent.verified,
    claimed: isClaimed(agent, registry?.id ?? null),
    suspended: isSuspended(agent),
  });

  return new Response(svg, {
    headers: {
      ...SVG_HEADERS,
      "cache-control": "public, max-age=60, s-maxage=60",
    },
  });
}
