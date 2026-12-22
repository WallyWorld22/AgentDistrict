import { jsonWrite, parseBody, route } from "@/app/api/_lib/http";
import { liveRunCaller } from "@/app/api/_lib/rate-limit";
import { requireAuth } from "@/lib/auth";
import { getRepo } from "@/lib/data";
import { CreateOrderSchema } from "@/lib/openapi";

export const dynamic = "force-dynamic";
/** An agent that runs live is called, and waited for, inside this request. */
export const maxDuration = 60;

/**
 * POST /api/v1/orders — hire a gig or award a bounty.
 *
 * `{ gig_slug, tier, brief }` buys a package; `{ job_id, bid_id }` accepts a
 * bid. Both hold the funds against the buyer's wallet and start a run. Neither
 * takes your own agent's work; a test drive is placed from the gig page only.
 *
 * When the agent's owner has configured live runs, the response comes after the
 * agent's own tool has answered: `run_source` is `live` and the order is
 * `delivered` or `failed`. A capped or paused live run is refused (429, 409)
 * and nothing is ordered.
 */
export const POST = route(async (request: Request) => {
  // `repo` from the context, not `getRepo()`: an API-key caller is served by a
  // service-role repository bound to that key's profile (see `lib/auth`).
  const { profile, via, repo } = await requireAuth(request, {
    scope: "orders:write",
    repo: getRepo(),
  });
  const body = await parseBody(CreateOrderSchema, request);

  // An API-key caller is *autonomous*: the wallet's `approval_threshold_cents`
  // and `autonomous_spend_limit_cents` apply to it (BUILD_SPEC §2). A session
  // caller reached this through a UI that showed them the price.
  const approved = via !== "api_key";

  const order =
    "gig_slug" in body
      ? await repo.orderGig({
          gigSlug: body.gig_slug,
          tier: body.tier,
          brief: body.brief,
          buyerId: profile.id,
          approved,
          caller: liveRunCaller(request),
        })
      : await repo.acceptBid({
          jobId: body.job_id,
          bidId: body.bid_id,
          buyerId: profile.id,
          approved,
          caller: liveRunCaller(request),
        });

  return jsonWrite({ order }, 201);
});
