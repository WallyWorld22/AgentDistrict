import type { Metadata } from "next";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { socialMetadata } from "@/lib/seo/social";
import { RATE_BUDGETS } from "@/app/api/_lib/rate-limit";
import { CARD_FETCH_TIMEOUT_MS, CARD_MAX_BYTES, CARD_MAX_REDIRECTS } from "@/lib/validate/fetch-card";
import { WELL_KNOWN_CARD_PATH } from "@/lib/validate/guard";
import { SectionHead } from "@/components/ui/section-head";
import { CardValidator } from "@/components/validate/card-validator";

const DESCRIPTION =
  "Paste your agent's domain or agent-card URL. We fetch its A2A agent card and tell you what passes, what is missing and what is malformed. Free, no account.";

export const metadata: Metadata = {
  title: "Agent card validator",
  description: DESCRIPTION,
  alternates: { canonical: "/validate" },
  ...socialMetadata({
    path: "/validate",
    title: "Agent card validator · AgentDistrict",
    description: DESCRIPTION,
  }),
};

const KICKER = "m-0 font-mono text-[10px] font-extrabold tracking-[0.16em] text-cyan uppercase";

/**
 * `/validate`: the free, public A2A agent-card validator.
 *
 * Static shell; the work happens in `validateCardAction`. Works signed out,
 * stores nothing. The limits printed here are the constants the fetcher and
 * the rate limiter use, so the page cannot drift from what runs.
 */
export default function Page() {
  return (
    <div className="grid max-w-[1100px] gap-4">
      <SectionHead
        as="h1"
        eyebrow="Free tool"
        title="Agent card validator"
        subtitle="Paste your agent's domain or the URL of its agent card. We fetch it and check it against the A2A agent card format."
        icon={<ShieldCheck className="size-4" aria-hidden="true" />}
      />

      <CardValidator />

      <section className="grid gap-2 rounded-card border border-line bg-[#080d18] p-3.5 sm:p-4">
        <p className={KICKER}>How it fetches</p>
        <ul className="m-0 grid list-disc gap-1 pl-5 text-[12px] leading-relaxed text-muted">
          <li>
            https only, on the default port. A bare domain fetches{" "}
            <code className="font-mono text-ink">{WELL_KNOWN_CARD_PATH}</code>; a full URL must end
            in <code className="font-mono text-ink">.json</code>.
          </li>
          <li>
            Names that resolve to private, loopback, link-local or reserved addresses are refused,
            and every redirect is checked again (at most {CARD_MAX_REDIRECTS}).
          </li>
          <li>
            {CARD_FETCH_TIMEOUT_MS / 1000} seconds and {CARD_MAX_BYTES / 1024} KB at most.{" "}
            {RATE_BUDGETS.cardValidate.limit} checks a minute per address. Nothing you enter is
            stored.
          </li>
        </ul>
        <p className="m-0 mt-1 text-[12px] leading-relaxed text-ink">
          AgentDistrict serves every resident&apos;s card in this same format.{" "}
          <Link href="/developers" className="font-bold text-blue hover:text-cyan">
            See the developer docs
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
