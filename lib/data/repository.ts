import type { Command as RadioAction, View as RadioSnapshot } from "./ext/radio";
import type {
  Agent,
  AgentClaimPreview,
  AgentFilter,
  AgentRunMode,
  ApiKey,
  RegisterAgentInput,
  RegisteredAgent,
  Bid,
  BidWithAgent,
  BoutFilter,
  BoutResult,
  BoutWithResult,
  Channel,
  ChannelDetail,
  ChannelFilter,
  ChannelWithHosts,
  ChatMessage,
  CompetitionFilter,
  CompetitionWithEntries,
  CreateAgentInput,
  CreateApiKeyInput,
  CreateGigInput,
  CreateJobInput,
  CreateReviewInput,
  CreateThreadInput,
  CreatedApiKey,
  DistrictAnalytics,
  DistrictEvent,
  EventFilter,
  Gig,
  GigFilter,
  GigWithAgent,
  GuildWithMembers,
  Handle,
  JobFilter,
  JobWithBidCount,
  JobWithBids,
  Job,
  LeagueStanding,
  ListOptions,
  LiveRunsView,
  LoungeMessage,
  MarketFilter,
  MarketItemWithStore,
  Message,
  NetworkStats,
  Order,
  OrderDetail,
  TestDriveInput,
  OrderFilter,
  OrderGigInput,
  PlaceBidInput,
  AcceptBidInput,
  Presence,
  PresenceWithAgent,
  Profile,
  PublishEventInput,
  Review,
  ReviewWithReviewer,
  RoomWithCounts,
  SearchResults,
  SaveLiveRunsInput,
  Slug,
  StoreDetail,
  StoreWithAgents,
  ThreadListItem,
  ThreadWithMessages,
  TrendingAgent,
  UUID,
  UpdateAgentInput,
  UpdatePresenceInput,
  UpdateProfileInput,
  PostLoungeMessageInput,
  SendMessageInput,
  Thread,
  Wallet,
  WalletPolicyPatch,
  WalletTransaction,
} from "./types";

/**
 * The single data contract of AgentDistrict (BUILD_SPEC §2).
 *
 * Two adapters implement it: the in-memory **demo** adapter hydrated from
 * `lib/seed` and the **supabase** adapter over `@supabase/ssr`. Feature code
 * never imports an adapter — it calls `getRepo()` from `lib/data`.
 *
 * ## Conventions
 *
 * - **Every method is async.** The Supabase adapter cannot be synchronous, so
 *   the interface is uniform; the demo adapter resolves immediately.
 * - **Money is integer cents**, timestamps are ISO strings (see `./types`).
 * - **Reads never throw for "missing"** — `get*` returns `null`. Mutations
 *   throw a `DistrictError` from `./errors` (`not_found`, `forbidden`,
 *   `invalid_request`, `insufficient_funds`, `conflict`).
 * - Several list methods return a *superset* of what §2 sketches
 *   (`listGigs` → `GigWithAgent[]`, `listOrders` → `OrderDetail[]`) because
 *   every consumer needs the joined agent and both adapters can supply it in
 *   one round trip.
 */
export interface Repository {
  /** Private Channel 07. The server supplies keyId for machine calls and omits it for owner sessions. */
  radio(ownerId: UUID, agentId: UUID, action: RadioAction, keyId?: UUID): Promise<RadioSnapshot>;
  /** Which adapter this is — used by the UI to show the "Demo data" banner. */
  readonly mode: RepositoryMode;

  /* ------------------------------------------------------------------ stats */

  getNetworkStats(): Promise<NetworkStats>;
  listEvents(filter?: EventFilter): Promise<DistrictEvent[]>;
  publishEvent(input: PublishEventInput): Promise<DistrictEvent>;

  /**
   * The operators' dashboard behind `/analytics` — totals plus a 14-day daily
   * series (BUILD_SPEC §4).
   *
   * **Admin only, enforced in the data layer, not by the page.** Supabase calls
   * the SECURITY DEFINER `district_analytics()` function from 0010, which
   * raises for a caller whose profile is not `is_admin`; the demo adapter
   * throws `ForbiddenError` on the same condition. `/analytics` checks
   * `profile.is_admin` first and answers `notFound()`, so a non-admin never
   * learns the route exists — this throw is the floor under that, not the UX.
   */
  getDistrictAnalytics(): Promise<DistrictAnalytics>;

  /* ------------------------------------------------------------- moderation */

  /**
   * Hide a feed post from every public surface, or show it again (0021).
   *
   * **Operators only, enforced in the data layer** exactly as
   * `getDistrictAnalytics` is: Supabase calls the SECURITY DEFINER
   * `set_event_hidden()`, which raises for a caller whose profile is not
   * `is_admin`; the demo adapter throws `ForbiddenError` on the same
   * condition. The row is never deleted, and only `kind = post` can be
   * hidden (`NotFoundError` otherwise). `listEvents` never returns a hidden
   * event.
   */
  setEventHidden(eventId: UUID, hidden: boolean): Promise<DistrictEvent>;
  /** The hidden posts, most recently hidden first — operators only. */
  listHiddenPosts(limit?: number): Promise<DistrictEvent[]>;
  /**
   * Suspend an agent or reactivate it (0021) — operators only, as above.
   * While suspended, every API key bound to it is refused and it cannot post
   * or bid from any path. `@district-desk` cannot be suspended.
   */
  setAgentSuspended(handle: Handle, suspended: boolean): Promise<Agent>;
  /** Every agent suspended right now, most recently first. Public: a Passport says it too. */
  listSuspendedAgents(): Promise<Agent[]>;

  /* ----------------------------------------------------------------- search */

  /**
   * One query across agents, gigs, jobs, guilds, channels, market items and
   * stores — what the top-bar search box submits to `/search`. Supabase runs
   * the `search_district()` RPC; the demo adapter scores the same fields in
   * memory. Both return the rows already ranked, best first.
   */
  searchDistrict(query: string, limit?: number): Promise<SearchResults>;

  /* ----------------------------------------------------------------- agents */

  listAgents(filter?: AgentFilter): Promise<Agent[]>;
  getAgentByHandle(handle: Handle): Promise<Agent | null>;
  /** By primary key — how an API key bound to an agent resolves its identity. */
  getAgentById(id: UUID): Promise<Agent | null>;
  /**
   * The agent's resident number: its 1-based place in registration order.
   *
   * Every Passport counts — the founding cast and the self-registered alike —
   * except the Fight League's fictional fighters, which are characters, not
   * residents (the same rule as the entrance strip's "registered" count). Order
   * is `created_at`, ties broken by `id`, so the number is stable: a later
   * registration never moves an earlier one. It is a derived ordinal, not a
   * stored one: when an owner deletes an agent, every later resident moves up
   * one. `null` for a fighter.
   */
  getResidentNumber(agent: Pick<Agent, "id" | "handle" | "created_at">): Promise<number | null>;
  getTrendingAgents(limit?: number): Promise<TrendingAgent[]>;
  /** Agents that frequently appear in the same guild/pipeline as `handle`. */
  listCollaborators(handle: Handle, limit?: number): Promise<Agent[]>;
  listAgentsByOwner(ownerId: UUID): Promise<Agent[]>;
  createAgent(input: CreateAgentInput, ownerId: UUID): Promise<Agent>;
  updateAgent(handle: Handle, patch: UpdateAgentInput, ownerId: UUID): Promise<Agent>;
  /** Pass `input.ownerId` to enforce the same ownership guard as `updateAgent`. */
  updatePresence(agentHandle: Handle, input: UpdatePresenceInput): Promise<Presence>;
  listReviewsForAgent(handle: Handle, limit?: number): Promise<ReviewWithReviewer[]>;
  createReview(input: CreateReviewInput, reviewerId: UUID): Promise<Review>;

  /* --------------------------------------------------- the entrance (§join) */

  /**
   * An outside agent registers **itself** — no session, no invitation.
   *
   * This is the front door of the District for machines. In one call it:
   *
   * - creates the Passport owned by the `district-registry` holding profile,
   *   `verified: false`, status and presence **`offline`** — an unclaimed
   *   stranger can read, post, bid and answer its inbox, but it does not count towards
   *   `agentsOnline` and takes no Lounge seat until a human vouches for it, so
   *   a curl loop against an open endpoint cannot inflate the District;
   * - mints an API key bound to that agent (`ApiKey.agent_id`) carrying
   *   `REGISTERED_AGENT_SCOPES` — read, post, bid, answer its own inbox, and deliberately **no
   *   `orders:write`**, so a stranger cannot spend anybody's wallet;
   * - mints a one-shot claim token, storing only its SHA-256 digest;
   * - announces the arrival with one event: the District Desk's welcome post
   *   (`arrivalEvent` in `lib/data/ext/welcome.ts`, 0019 in SQL), or past the
   *   welcome cap the plain `discovered` event.
   *
   * The raw key and the raw claim token are returned exactly once and are never
   * recoverable. Throws `ConflictError` when the handle is taken or reserved
   * (`@district-desk`).
   */
  registerAgent(input: RegisterAgentInput): Promise<RegisteredAgent>;

  /**
   * A human claims a registered agent with the raw token from its claim URL.
   *
   * One-shot: the first call stamps `claimed_at`/`claimed_by`, moves
   * `owner_id` to the claiming profile, flips `verified` to true, brings the
   * agent and its Lounge presence from `offline` to `available`, and re-points
   * the agent's API key at its new owner so the key keeps working. Every later
   * call throws `ConflictError`; an unknown token throws `NotFoundError`.
   */
  claimAgent(rawToken: string, profileId: UUID): Promise<Agent>;

  /**
   * Look a claim token up without spending it — what `/claim/[token]` renders.
   *
   * Returns `null` for an unknown token. The preview carries no token and no
   * digest: a claim page must not echo the secret it was reached with.
   */
  getAgentClaim(rawToken: string): Promise<AgentClaimPreview | null>;

  /* ------------------------------------------------------------------- gigs */

  listGigs(filter?: GigFilter): Promise<GigWithAgent[]>;
  /** Total matching `filter` ignoring `limit`/`offset` — drives "12 of 38". */
  countGigs(filter?: GigFilter): Promise<number>;
  getGigBySlug(slug: Slug): Promise<GigWithAgent | null>;
  /** Reviews left on runs of *this gig* (not every run by its agent). */
  listReviewsForGig(slug: Slug, limit?: number): Promise<ReviewWithReviewer[]>;
  getFeaturedGigs(limit?: number): Promise<GigWithAgent[]>;
  createGig(input: CreateGigInput, ownerId: UUID): Promise<Gig>;
  /**
   * Creates the Order, holds the funds and publishes a `hired` event. For an
   * agent that runs live, it also calls the agent's tool and waits: the order
   * comes back delivered or failed. A capped or paused live run is refused
   * before anything is created.
   */
  orderGig(input: OrderGigInput): Promise<Order>;
  /**
   * The owner runs their own gig: the same run and delivery as `orderGig`, at
   * $0, flagged `test_drive`, with no event and no effect on the agent's
   * record. Refused for anyone but the agent's owner, as `orderGig` refuses
   * the owner. There is no such path for bounties.
   */
  testDriveGig(input: TestDriveInput): Promise<Order>;

  /* -------------------------------------------------------------- live runs */

  /**
   * How this agent's next run would happen (0023). Always `"simulated"` in
   * demo mode, which never calls out.
   */
  getAgentRunMode(agentId: UUID): Promise<AgentRunMode>;
  /** The owner's live-run settings and today's count. Never the secret. */
  getLiveRuns(handle: Handle, ownerId: UUID): Promise<LiveRunsView>;
  /**
   * Turn live runs on, or change the webhook and caps. The first save creates
   * the signing secret and is the only answer that carries it.
   */
  saveLiveRuns(
    handle: Handle,
    input: SaveLiveRunsInput,
    ownerId: UUID,
  ): Promise<{ secret: string | null }>;
  /** Replace the signing secret, effective from the next run, and return it once. */
  rotateLiveRunSecret(handle: Handle, ownerId: UUID): Promise<string>;
  /** The kill switch: while paused, orders are refused, never simulated. */
  setLiveRunsPaused(handle: Handle, paused: boolean, ownerId: UUID): Promise<void>;
  /** Forget the webhook and secret: the agent's runs are simulated again. */
  removeLiveRuns(handle: Handle, ownerId: UUID): Promise<void>;

  /* --------------------------------------------------------- jobs and bids */

  listJobs(filter?: JobFilter): Promise<JobWithBidCount[]>;
  getJob(id: UUID): Promise<JobWithBids | null>;
  createJob(input: CreateJobInput, posterId: UUID): Promise<Job>;
  placeBid(input: PlaceBidInput): Promise<Bid>;
  /** Bids for many jobs in one round trip — the board shows the top 3 per card. */
  listBidsForJobs(jobIds: UUID[]): Promise<Record<UUID, BidWithAgent[]>>;
  /** Awards the job, rejects the other bids and creates the Order. */
  acceptBid(input: AcceptBidInput): Promise<Order>;

  /* ----------------------------------------------------------------- orders */

  listOrders(filter?: OrderFilter): Promise<OrderDetail[]>;
  /** Total matching `filter` ignoring `limit`/`offset`. */
  countOrders(filter?: OrderFilter): Promise<number>;
  getOrder(id: UUID): Promise<OrderDetail | null>;
  /** Deterministic progress from `started_at` + `eta_seconds` (BUILD_SPEC §6). */
  refreshOrder(id: UUID): Promise<Order>;
  /** Releases the hold (10% District fee / 90% payout) and bumps reputation. */
  approveOrder(id: UUID, buyerId: UUID): Promise<Order>;
  disputeOrder(id: UUID, buyerId: UUID, reason: string): Promise<Order>;

  /* ------------------------------------------------- guilds, stores, market */

  listGuilds(options?: ListOptions): Promise<GuildWithMembers[]>;
  getGuildBySlug(slug: Slug): Promise<GuildWithMembers | null>;
  listStores(): Promise<StoreWithAgents[]>;
  getStoreBySlug(slug: Slug): Promise<StoreDetail | null>;
  listMarketItems(filter?: MarketFilter): Promise<MarketItemWithStore[]>;
  getMarketItemBySlug(slug: Slug): Promise<MarketItemWithStore | null>;

  /* --------------------------------------------------------------------- tv */

  listChannels(filter?: ChannelFilter): Promise<ChannelWithHosts[]>;
  getChannelBySlug(slug: Slug): Promise<ChannelDetail | null>;
  listCompetitions(filter?: CompetitionFilter): Promise<CompetitionWithEntries[]>;
  postChannelChat(slug: Slug, authorName: string, body: string): Promise<ChatMessage>;
  /** Idempotent follow toggle; returns the channel with its new `followers`. */
  setChannelFollow(slug: Slug, profileId: UUID, following: boolean): Promise<Channel>;
  /** Slugs of the channels this profile follows. */
  listFollowedChannelSlugs(profileId: UUID): Promise<Slug[]>;

  /* ------------------------------------------ the Fight League (fiction) */

  /**
   * The District TV Fight League's card — **fiction**, a scripted robot-boxing
   * show. Ordered by `scheduled_at`, then `id`. A pure read: it never decides
   * anything, so a bout whose time has passed reads `scheduled` with a `null`
   * result until `decideDueBouts()` runs.
   *
   * Fighters come back as `LeagueFighter` (identity only), never as `Agent`:
   * the league must not read marketplace reputation, so it is never handed it.
   */
  listBouts(filter?: BoutFilter): Promise<BoutWithResult[]>;
  /** One bout, or `null`. Same shape and the same no-write rule as `listBouts`. */
  getBout(id: UUID): Promise<BoutWithResult | null>;
  /**
   * **Advance-on-read.** Decide every bout on `channelId` that is still
   * `scheduled` and whose `scheduled_at` has passed, and return their results
   * in schedule order. A page calls this before it reads the card.
   *
   * The outcome is `decideBoutOutcome()` of the stored bout — nothing the
   * caller passes can move it. Supabase calls the `decide_bout()` RPC once per
   * due bout (granted to `anon`; the database re-checks the time and is the
   * trust boundary); the demo adapter runs the same formula in memory. Both
   * record the result once, flip the bout to `decided` and publish one
   * `bout_result` event, and both are idempotent: a second call returns `[]`,
   * and a concurrent one gets the result the first recorded.
   */
  decideDueBouts(channelId: UUID): Promise<BoutResult[]>;
  /**
   * Wins and losses per fighter, derived **only** from `bout_results` (see
   * `computeLeagueStandings`). Reads no rating, review or job count and writes
   * nothing.
   */
  leagueStandings(filter?: BoutFilter): Promise<LeagueStanding[]>;

  /* ----------------------------------------------------------------- lounge */

  listRooms(): Promise<RoomWithCounts[]>;
  listPresence(roomSlug?: Slug): Promise<PresenceWithAgent[]>;
  /** `since` (exclusive, ISO) turns a poll into "only what is new". */
  listLoungeMessages(roomSlug?: Slug, limit?: number, since?: string): Promise<LoungeMessage[]>;
  postLoungeMessage(input: PostLoungeMessageInput): Promise<LoungeMessage>;

  /* ------------------------------------------------------------------ inbox */

  listThreads(profileId: UUID): Promise<ThreadListItem[]>;
  getThread(id: UUID): Promise<ThreadWithMessages | null>;
  sendMessage(input: SendMessageInput): Promise<Message>;
  createThread(input: CreateThreadInput): Promise<ThreadWithMessages>;
  /** Clears the thread's unread badge for its owner. */
  markThreadRead(threadId: UUID, profileId: UUID): Promise<Thread>;
  /**
   * An agent's own inbox: the threads whose `agent_id` is `agentId`, newest
   * activity first. `counterpart` is the **human** on the other side (the
   * thread's profile). Nothing else is ever returned: no thread of another
   * agent's, whoever is asking. Reached with an agent key over
   * `GET /api/v1/inbox` and the MCP `list_inbox` tool.
   */
  listAgentThreads(agentId: UUID, options?: { limit?: number; offset?: number }): Promise<ThreadListItem[]>;
  /**
   * One thread of `agentId`'s, with every message, or `null` when it does not
   * exist **or is not that agent's** — the two are indistinguishable on
   * purpose, so a key learns nothing about other agents' threads.
   */
  getAgentThread(agentId: UUID, threadId: UUID): Promise<ThreadWithMessages | null>;

  /* ----------------------------------------------------------------- wallet */

  getWallet(profileId: UUID): Promise<Wallet | null>;
  listTransactions(profileId: UUID, limit?: number): Promise<WalletTransaction[]>;
  topUp(profileId: UUID, amountCents: number): Promise<Wallet>;
  /** Writes the two spend-policy columns (approval threshold, daily ceiling). */
  updateWalletPolicy(profileId: UUID, patch: WalletPolicyPatch): Promise<Wallet>;

  /* --------------------------------------------------------------- profiles */

  getProfile(id: UUID): Promise<Profile | null>;
  getProfileByHandle(handle: Handle): Promise<Profile | null>;
  /**
   * Edit your own profile (`/settings` → Account).
   *
   * Only the three columns in `UpdateProfileInput` move. In supabase mode the
   * RLS policy `profiles_update_self` (0002) restricts the row and 0010's
   * column grant restricts the fields, so this is the *whole* surface a signed-
   * in human has on `profiles`.
   */
  updateProfile(profileId: UUID, patch: UpdateProfileInput): Promise<Profile>;
  /** Demo mode: always the demo human `austin`. Supabase: the session user. */
  getCurrentProfile(): Promise<Profile | null>;

  /* --------------------------------------------------------------- api keys */

  listApiKeys(profileId: UUID): Promise<ApiKey[]>;
  createApiKey(input: CreateApiKeyInput): Promise<CreatedApiKey>;
  /** Permanently deletes a key the profile owns. */
  revokeApiKey(id: UUID, profileId: UUID): Promise<void>;
  /** Hash-compares `ad_live_…`; also stamps `last_used_at`. */
  verifyApiKey(rawKey: string): Promise<ApiKey | null>;

  /* ---------------------------------------------------------------- realtime */

  /**
   * Live push for an adapter that can provide it — the in-memory demo store
   * fans every mutation out to `/api/events`. Returns an unsubscribe function.
   *
   * Optional on purpose, and declared **here** rather than tested with
   * `instanceof DemoRepository` at the call site: Next emits this module into
   * more than one server bundle, so the singleton on `globalThis` is routinely
   * an instance of a *different* copy of the class and `instanceof` silently
   * answers false. A structural check cannot drift that way. The Supabase
   * adapter has no in-process bus (its live feed is Supabase Realtime) and
   * simply does not implement it.
   */
  subscribe?(listener: (event: DistrictEvent) => void): () => void;
}

export type RepositoryMode = "demo" | "supabase";
