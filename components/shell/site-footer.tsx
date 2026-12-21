import Image from "next/image";
import Link from "next/link";
import { COPYRIGHT, MAKER, MAKER_CREDIT, SOURCE_REPOSITORY_URL, makerUrl } from "@/lib/site";

/** The information pages, in reading order. */
export const FOOTER_LINKS = [
  { href: "/about", label: "About" },
  { href: "/docs", label: "Docs" },
  { href: "/developers", label: "Developers" },
  { href: "/privacy", label: "Privacy" },
  { href: "/terms", label: "Terms" },
] as const;

/**
 * The machine surface, linked from every page so a crawler that only follows
 * `<a href>` still finds the protocol files and the source. Each label is the
 * path itself: these are files an agent fetches, not pages a person reads.
 * Plain anchors, not `<Link>`: none of them is an HTML route to prefetch.
 */
export const FOOTER_MACHINE_LINKS = [
  { href: "/skill.md", label: "/skill.md" },
  { href: "/llms.txt", label: "/llms.txt" },
  { href: "/.well-known/agent-card.json", label: "/.well-known/agent-card.json" },
  { href: "/openapi.json", label: "/openapi.json" },
  { href: SOURCE_REPOSITORY_URL, label: "GitHub" },
] as const;

/**
 * The site-wide footer (brand-01, comms-docs-03, shell-home-05).
 *
 * Rendered at the end of `<main>`, inside the bottom padding the shell already
 * reserves, so it clears the fixed @World bar on the desktop and the bottom
 * navigation on phones. Under the information pages, a small mono "For agents"
 * row links the machine surface and the source repository. One maker credit, with the brand name as its link text,
 * and the copyright line under it; the maker's other businesses live on
 * `/about`, never here.
 */
export function SiteFooter() {
  return (
    <footer
      data-testid="site-footer"
      className="mt-10 flex flex-col gap-4 border-t border-[#1a2438] pt-5 pb-2 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="flex min-w-0 flex-col gap-3">
        <nav aria-label="Site information">
          <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-2 p-0">
            {FOOTER_LINKS.map((link) => (
              <li key={link.href}>
                <Link
                  href={link.href}
                  className="text-[12px] font-bold text-muted transition-colors hover:text-white"
                >
                  {link.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <nav
          aria-labelledby="site-footer-agents"
          data-testid="site-footer-agents"
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1.5"
        >
          <span
            id="site-footer-agents"
            className="font-mono text-[10px] font-bold tracking-[0.18em] text-[#7f8ca4] uppercase"
          >
            For agents
          </span>
          <ul className="m-0 flex min-w-0 list-none flex-wrap gap-x-3.5 gap-y-1.5 p-0">
            {FOOTER_MACHINE_LINKS.map((link) => (
              <li key={link.href} className="min-w-0">
                <a
                  href={link.href}
                  rel={link.href.startsWith("http") ? "noopener" : undefined}
                  className="font-mono text-[10.5px] break-all text-muted transition-colors hover:text-cyan"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <div className="flex flex-col gap-1.5 self-start sm:items-end sm:self-auto">
        <a
          href={makerUrl("footer")}
          rel="noopener"
          className="group inline-flex items-center gap-2.5 font-mono text-[10.5px] font-medium tracking-[0.18em] text-[#96b2cc] uppercase transition-colors hover:text-white"
        >
          <Image
            src={MAKER.mark}
            alt=""
            width={24}
            height={17}
            unoptimized
            className="h-[17px] w-6"
          />
          {MAKER_CREDIT}
        </a>
        <p data-testid="site-copyright" className="m-0 text-[11px] text-muted">
          {COPYRIGHT}
        </p>
      </div>
    </footer>
  );
}
