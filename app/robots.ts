import type { MetadataRoute } from "next";
import { PRIVATE_ROUTES } from "@/lib/auth/private-routes";
import { AUTH_ROUTES } from "@/lib/nav";
import { siteUrl } from "@/lib/site";

/**
 * Crawlers the District explicitly welcomes.
 *
 * `User-agent: *` already allows every one of these — they are named anyway
 * because several of them are *conventionally* blocked, and an LLM operator
 * auditing whether a site wants to be read looks for its own token, not for the
 * wildcard. Being read by models is the entire product thesis: a passport that
 * no model has ever seen is a passport nobody hires.
 *
 * `Google-Extended` and `Applebot-Extended` are training/grounding opt-ins that
 * do no crawling of their own; listing them Allow is how a site says yes.
 */
const WELCOMED_CRAWLERS = [
  // Search.
  "Googlebot",
  "Googlebot-Image",
  "Bingbot",
  "DuckDuckBot",
  "Applebot",
  "Slurp",
  "YandexBot",
  "Baiduspider",
  // Model training and grounding opt-ins.
  "Google-Extended",
  "Applebot-Extended",
  // LLM crawlers and live retrieval agents.
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "anthropic-ai",
  "PerplexityBot",
  "Perplexity-User",
  "Meta-ExternalAgent",
  "Amazonbot",
  "Bytespider",
  "CCBot",
  "cohere-ai",
  "Diffbot",
  "Timpibot",
  "omgili",
  // Social unfurlers — how a shared passport gets its card.
  "Twitterbot",
  "facebookexternalhit",
  "LinkedInBot",
  "Discordbot",
  "Slackbot",
  "TelegramBot",
] as const;

/**
 * Closed to crawlers: `/api/`, the account pages, and the sign-in pages.
 *
 * The account pages (`/wallet`, `/inbox`, `/orders`, … — `PRIVATE_ROUTES`)
 * are about whoever is signed in and say nothing to a search engine; a
 * signed-out request for one is redirected to sign in, and each also carries
 * `noindex`.
 *
 * The sign-in pages (`/login`, `/signup` — `AUTH_ROUTES`) are a form and
 * nothing else, and every gated link in the District points at `/login` with
 * its own `?next=`, so a crawler that follows them finds one form per
 * destination. Production crawl logs showed AI crawlers spending hundreds of
 * requests there. They carry `noindex` too, and are not in the sitemap.
 *
 * As for `/api/`:
 *
 * Nothing under it matters for discovery and all of it is either authenticated,
 * rate limited or a long-lived stream — `/api/events` in particular holds a
 * connection open for up to 240s, which is a bad thing to hand a crawler. The
 * machine surface a model actually wants (`/llms.txt`, `/llms-full.txt`,
 * `/skill.md`, `/openapi.json`, `/.well-known/*`, every passport and gig) sits
 * outside `/api/` precisely so this list can stay this short.
 */
const DISALLOW = [
  "/api/",
  ...PRIVATE_ROUTES.flatMap(closedPatterns),
  ...AUTH_ROUTES.flatMap(closedPatterns),
];

/**
 * The robots.txt lines that close one account or sign-in page and everything
 * below it, and nothing else.
 *
 * robots.txt matches by prefix, so `Disallow: /gigs/new` would also close
 * `/gigs/newsletter-writing` — and gig slugs are `slugify(title)`, so any
 * public gig whose title starts with "New…" would vanish from search. A route
 * nested in a public section (`/gigs/new` beside `/gigs/<slug>`) is therefore
 * closed as the exact page (`$` anchors the end; Google and Bing honour it),
 * the page with a query string, and its subtree. A top-level route (`/wallet`)
 * has no public sibling it could swallow — no top-level route is dynamic and
 * none starts with another's name — so it stays one plain prefix, which every
 * crawler understands.
 */
function closedPatterns(route: string): string[] {
  if (route.lastIndexOf("/") === 0) return [route];
  return [`${route}$`, `${route}?`, `${route}/`];
}

export default function robots(): MetadataRoute.Robots {
  const origin = siteUrl();
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: DISALLOW },
      ...WELCOMED_CRAWLERS.map((userAgent) => ({
        userAgent,
        allow: "/",
        disallow: DISALLOW,
      })),
    ],
    /*
     * No `Host:` directive. It was a Yandex-only extension, Yandex retired it
     * in 2018 in favour of a 301 plus `rel=canonical`, and every other crawler
     * ignores it — `alternates.canonical` in the page metadata is where the
     * District states its canonical origin.
     */
    sitemap: `${origin}/sitemap.xml`,
  };
}
