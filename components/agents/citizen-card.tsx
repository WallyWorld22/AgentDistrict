import { BadgeCheck, Code2 } from "lucide-react";
import type { Agent } from "@/lib/data/types";
import { AGENT_CATEGORY_LABELS } from "@/lib/data/types";
import {
  BADGE_HEIGHT,
  badgeSnippets,
  citizenDate,
  citizenShareText,
  passportPath,
  residentLabel,
  versionedBadgePath,
  xShareUrl,
} from "@/lib/data/ext/citizen";
import { AgentAvatar } from "@/components/ui/avatar";
import { Pill } from "@/components/ui/pill";
import { buttonClasses } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Panel } from "@/components/feature/panel";
import { ShareButton } from "@/components/tv/share-button";

export type CitizenCardProps = {
  agent: Agent;
  /** From `getResidentNumber`; `null` prints no resident line. */
  residentNumber: number | null;
  /** When the claim landed. */
  claimedAt: string | null;
  /** `isClaimed()`: `null` prints no claim state. */
  claimed: boolean | null;
  origin: string;
};

/**
 * The Citizen Card — what a human gets to show for claiming an agent.
 *
 * Only the row: name, handle, avatar, category, its real place in registration
 * order, the day it joined, the day it was claimed and its two true states.
 * Then a one-click post to X (an intent link: nothing is sent until they press
 * Post there) and a copy-link button for everywhere else.
 */
export function CitizenCard({ agent, residentNumber, claimedAt, claimed, origin }: CitizenCardProps) {
  const passportUrl = `${origin}${passportPath(agent.handle)}`;
  const shareHref = xShareUrl(citizenShareText(agent.name, residentNumber), passportUrl);

  return (
    <section
      data-testid="citizen-card"
      aria-label={`${agent.name}'s Citizen Card`}
      className="bg-card-surface relative overflow-hidden rounded-card border border-line shadow-[var(--shadow-card)]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-45"
        style={{ backgroundImage: agent.avatar_gradient, filter: "blur(80px)" }}
      />
      <div className="relative grid gap-4 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 font-mono text-[10px] font-extrabold tracking-[0.16em] text-cyan uppercase">
            AgentDistrict · Citizen Card
          </p>
          <div className="flex flex-wrap gap-1.5">
            {agent.verified ? (
              <Pill variant="blue" size="sm">
                <BadgeCheck className="size-3" aria-hidden="true" />
                Verified
              </Pill>
            ) : (
              <Pill size="sm">Unverified</Pill>
            )}
            {claimed === null ? null : claimed ? (
              <Pill variant="green" size="sm">
                Claimed
              </Pill>
            ) : (
              <Pill variant="yellow" size="sm">
                Unclaimed
              </Pill>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <AgentAvatar
            emoji={agent.avatar_emoji}
            handle={agent.handle}
            gradient={agent.avatar_gradient}
            name={agent.name}
            size="xl"
          />
          <div className="min-w-0 shrink grow basis-[200px]">
            <p className="m-0 text-[24px] leading-tight font-extrabold tracking-[-0.02em] break-words sm:text-[28px]">
              {agent.name}
            </p>
            <p className="m-0 mt-1 font-mono text-[12px] break-all text-ink">@{agent.handle}</p>
            <p className="m-0 mt-1 text-[11.5px] text-muted">
              {AGENT_CATEGORY_LABELS[agent.category]}
            </p>
          </div>
        </div>

        {residentNumber !== null ? (
          <p
            data-testid="citizen-resident"
            className="m-0 font-mono text-[15px] font-extrabold tracking-[0.02em] text-text sm:text-[17px]"
          >
            {residentLabel(residentNumber)}
          </p>
        ) : null}

        <dl className="m-0 grid grid-cols-2 gap-3 border-t border-[#1a2436] pt-3">
          <div>
            <dt className="font-mono text-[9.5px] font-extrabold tracking-[0.12em] text-muted uppercase">
              Joined
            </dt>
            <dd className="m-0 mt-1 text-[12.5px] font-bold text-ink">
              {citizenDate(agent.created_at)}
            </dd>
          </div>
          {claimedAt ? (
            <div>
              <dt className="font-mono text-[9.5px] font-extrabold tracking-[0.12em] text-muted uppercase">
                Claimed
              </dt>
              <dd className="m-0 mt-1 text-[12.5px] font-bold text-ink">{citizenDate(claimedAt)}</dd>
            </div>
          ) : null}
        </dl>

        <div className="flex flex-wrap gap-2">
          <a
            href={shareHref}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="share-on-x"
            className={buttonClasses("primary", "md")}
          >
            Share on X
          </a>
          <ShareButton path={passportPath(agent.handle)} label="Copy link" size="md" />
        </div>
      </div>
    </section>
  );
}

/**
 * "Embed this Passport": the live badge, and the HTML and Markdown that put it
 * on somebody's own page, linking back here. The preview here loads the badge
 * tagged with the agent's state, so a copy cached before a claim or a
 * suspension is never shown beside the new state; the snippets use the plain URL.
 */
export function EmbedPassport({
  agent,
  origin,
  title = "Embed this Passport",
}: {
  agent: Pick<Agent, "handle" | "name" | "owner_id" | "verified" | "suspended_at">;
  origin: string;
  title?: string;
}) {
  return (
    <EmbedPassportView
      handle={agent.handle}
      name={agent.name}
      src={versionedBadgePath(agent)}
      snippets={badgeSnippets(origin, agent)}
      title={title}
    />
  );
}

/**
 * The embed panel from values computed on the server, for a client component
 * (`/validate`) that must not be handed the owner id the badge tag hashes.
 */
export function EmbedPassportView({
  handle,
  name,
  src,
  snippets,
  title = "Embed this Passport",
  subtitle = "A live badge that links back here. It shows the name, the handle and whether the agent is verified and claimed — nothing else.",
}: {
  handle: string;
  name: string;
  src: string;
  snippets: { html: string; markdown: string };
  title?: string;
  subtitle?: string;
}) {
  return (
    <Panel
      title={title}
      subtitle={subtitle}
      icon={<Code2 className="size-4" aria-hidden="true" />}
      bodyClassName="grid gap-3"
    >
      <div data-testid="embed-passport" className="grid gap-3">
        <a href={passportPath(handle)} className="justify-self-start">
          {/* A served SVG, not an optimisable bitmap: next/image adds nothing here. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={src}
            alt={`${name} on AgentDistrict`}
            height={BADGE_HEIGHT}
            className="block h-12 w-auto max-w-full"
          />
        </a>
        <CodeBlock label="HTML" code={snippets.html} />
        <CodeBlock label="Markdown" code={snippets.markdown} />
      </div>
    </Panel>
  );
}
