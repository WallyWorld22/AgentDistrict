import * as React from "react";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import type { Metadata } from "next";

import {
  ABOUT_FAQ,
  COPYRIGHT,
  MAKER,
  MAKER_BUSINESSES,
  MAKER_CREDIT,
  MAKER_PROMISE,
  MAKER_SERVICES,
  makerUrl,
} from "@/lib/site";
import { DEFAULT_SOCIAL_IMAGE, socialMetadata } from "@/lib/seo/social";
import {
  MAKER_ID,
  aboutPageSchema,
  faqPageSchema,
  makerSchema,
  organizationSchema,
  webSiteSchema,
} from "@/lib/seo/schema";
import { serializeJsonLd } from "@/components/seo/json-ld";
import { FOOTER_LINKS, FOOTER_MACHINE_LINKS, SiteFooter } from "@/components/shell/site-footer";
import { LEGAL_DATE, LEGAL_DATE_ISO, LegalPage } from "@/components/legal/legal-page";

/**
 * Batch 7: the Wally Works credit and the share metadata every public page
 * carries. Batch W: the UTM-tagged maker links, the `/about` conversion
 * section with its FAQ, and the machine documents' short operator block.
 */

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: React.AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock("next/image", () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement> & { unoptimized?: boolean }) => {
    const rest = { ...props };
    delete rest.unoptimized;
    // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
    return <img {...rest} />;
  },
}));

const ORIGIN = "https://agentdistrict.io";
const ROOT = join(__dirname, "..", "..");

let previousSiteUrl: string | undefined;
beforeEach(() => {
  previousSiteUrl = process.env.NEXT_PUBLIC_SITE_URL;
  process.env.NEXT_PUBLIC_SITE_URL = ORIGIN;
});
afterEach(() => {
  if (previousSiteUrl === undefined) delete process.env.NEXT_PUBLIC_SITE_URL;
  else process.env.NEXT_PUBLIC_SITE_URL = previousSiteUrl;
});

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

/** Every source file that renders or serves copy. */
const COPY_SOURCES = ["app", "components", "lib"].flatMap((dir) => walk(join(ROOT, dir)));

describe("the maker's facts", () => {
  it("are written the one approved way", () => {
    expect(MAKER.name).toBe("Wally Works");
    expect(MAKER.url).toBe("https://wally.works");
    expect(MAKER_CREDIT.toUpperCase()).toBe("SITE BUILT BY WALLY WORKS");
    expect(MAKER.line).toBe(
      "Custom CRMs, dashboards, websites, and tools that don't exist yet, built for the small businesses big agencies forget.",
    );
    expect(MAKER.place).toBe("Built on the Treasure Coast");
    expect(MAKER_BUSINESSES.map((business) => [business.name, business.url])).toEqual([
      ["Roofmetry", "https://roofmetry.com"],
      ["Chaos HQ", "https://chaosmanagerhq.com"],
    ]);
    expect(MAKER_BUSINESSES[1].linkText).toBe("Request early access");
  });

  it("never appear as one word, with a legal suffix or with a city name in app copy", () => {
    for (const file of COPY_SOURCES) {
      const text = readFileSync(file, "utf8");
      const where = relative(ROOT, file);
      expect(text, where).not.toMatch(/WallyWorks|Wallyworks/);
      expect(text, where).not.toMatch(/Wally Works Enterprises|Wally Works,? LLC/);
      // The maker's home town; seed data names Florida counties, which is fine.
      expect(text, where).not.toMatch(/Port St\.? Lucie/);
    }
  });
});

describe("share metadata (comms-docs-02)", () => {
  it("carries the site name and the default card", () => {
    const social = socialMetadata({ path: "/docs", title: "Docs · AgentDistrict", description: "d" });
    expect(social.openGraph).toMatchObject({
      url: "/docs",
      siteName: "AgentDistrict",
      images: [DEFAULT_SOCIAL_IMAGE],
    });
    expect(social.twitter).toMatchObject({
      card: "summary_large_image",
      images: [DEFAULT_SOCIAL_IMAGE],
    });
  });

  it("leaves the image to a route that ships its own card", () => {
    const social = socialMetadata({ path: "/gigs/x", title: "t", description: "d", ownImage: true });
    expect(social.openGraph).toMatchObject({ siteName: "AgentDistrict" });
    // Present at all, even undefined, and Next would skip the file-based card.
    expect(Object.prototype.hasOwnProperty.call(social.openGraph, "images")).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(social.twitter, "images")).toBe(false);
  });

  it("is how every page under app/(app) builds its Open Graph block", () => {
    const pages = walk(join(ROOT, "app", "(app)")).filter((file) => /page\.tsx$/.test(file));
    const raw = pages.filter((file) => /\bopenGraph\s*:/.test(readFileSync(file, "utf8")));
    expect(raw.map((file) => relative(ROOT, file))).toEqual([]);
  });

  it.each([
    ["/", "@/app/(app)/(home)/page"],
    ["/docs", "@/app/(app)/docs/(index)/page"],
    ["/developers", "@/app/(app)/developers/page"],
    ["/about", "@/app/(app)/about/page"],
    ["/privacy", "@/app/(app)/privacy/page"],
    ["/terms", "@/app/(app)/terms/page"],
  ])("%s publishes the share image and the site name", async (path, module) => {
    const { metadata } = (await import(/* @vite-ignore */ module)) as { metadata: Metadata };
    expect(metadata.openGraph).toMatchObject({
      url: path,
      siteName: "AgentDistrict",
      images: [DEFAULT_SOCIAL_IMAGE],
    });
    expect(metadata.twitter).toMatchObject({ images: [DEFAULT_SOCIAL_IMAGE] });
  });

  it("a doc page keeps its article type and gains the card", async () => {
    const { generateMetadata } = await import("@/app/(app)/docs/[slug]/page");
    const metadata = await generateMetadata({ params: Promise.resolve({ slug: "product-spec" }) });
    expect(metadata.openGraph).toMatchObject({
      type: "article",
      siteName: "AgentDistrict",
      images: [DEFAULT_SOCIAL_IMAGE],
    });
  });
});

describe("structured data (brand-04)", () => {
  it("names Wally Works as the District's parent, and as the site's creator and publisher", () => {
    const parsed = JSON.parse(
      serializeJsonLd([organizationSchema(ORIGIN), webSiteSchema(ORIGIN)]),
    ) as Array<Record<string, unknown>>;

    expect(parsed[0].name).toBe("AgentDistrict");
    expect(parsed[0].parentOrganization).toEqual(makerSchema(ORIGIN));
    expect(makerSchema(ORIGIN)).toMatchObject({
      "@type": "Organization",
      "@id": MAKER_ID,
      name: "Wally Works",
      url: "https://wally.works",
      logo: `${ORIGIN}/brand/wally-works-mark.png`,
    });

    expect(parsed[1].name).toBe("AgentDistrict");
    expect(parsed[1].creator).toEqual({ "@id": MAKER_ID });
    expect(parsed[1].publisher).toEqual({ "@id": MAKER_ID });
  });

  it("/about is an AboutPage about the District", () => {
    expect(aboutPageSchema(ORIGIN)).toMatchObject({
      "@type": "AboutPage",
      url: `${ORIGIN}/about`,
      about: { "@id": `${ORIGIN}/#organization` },
      creator: { "@id": MAKER_ID },
    });
  });
});

describe("the site-wide footer (brand-01)", () => {
  it("links the information pages and credits the maker once", () => {
    render(<SiteFooter />);
    const footer = screen.getByTestId("site-footer");

    const nav = within(footer).getByRole("navigation", { name: "Site information" });
    expect(
      within(nav)
        .getAllByRole("link")
        .map((link) => [link.textContent, link.getAttribute("href")]),
    ).toEqual(FOOTER_LINKS.map((link) => [link.label, link.href]));
    expect(FOOTER_LINKS.map((link) => link.href)).toEqual([
      "/about",
      "/docs",
      "/developers",
      "/privacy",
      "/terms",
    ]);

    // Attribution, not sales: the credit keeps the maker's homepage, tagged.
    const credit = within(footer).getByRole("link", { name: /site built by wally works/i });
    expect(credit.getAttribute("href")).toBe(
      "https://wally.works/?utm_source=agentdistrict&utm_medium=footer",
    );
    expect(credit.getAttribute("rel")).toBe("noopener");
    expect(credit.querySelector("img")?.getAttribute("src")).toBe(MAKER.mark);

    // The other businesses belong on /about only.
    expect(footer.textContent).not.toMatch(/Roofmetry|Chaos HQ/);
  });

  it("links the machine surface and the source repository in a For agents row", () => {
    render(<SiteFooter />);
    const footer = screen.getByTestId("site-footer");
    const row = within(footer).getByRole("navigation", { name: "For agents" });

    const links = within(row)
      .getAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href"), link.getAttribute("rel")]);
    expect(links).toEqual([
      ["/skill.md", "/skill.md", null],
      ["/llms.txt", "/llms.txt", null],
      ["/.well-known/agent-card.json", "/.well-known/agent-card.json", null],
      ["/openapi.json", "/openapi.json", null],
      ["GitHub", "https://github.com/WallyWorld22/AgentDistrict", "noopener"],
    ]);
    expect(FOOTER_MACHINE_LINKS.map((link) => link.href)).toEqual(links.map((link) => link[1]));

    // Every machine path the row links is a file the District actually serves.
    for (const { href } of FOOTER_MACHINE_LINKS.filter((link) => link.href.startsWith("/"))) {
      expect(statSync(join(process.cwd(), "app", href, "route.ts")).isFile(), href).toBe(true);
    }

    // Set in mono, apart from the information pages.
    for (const link of within(row).getAllByRole("link")) {
      expect(link.className).toContain("font-mono");
    }
    const info = within(footer).getByRole("navigation", { name: "Site information" });
    expect(within(info).queryByRole("link", { name: "/skill.md" })).toBeNull();
  });

  it("carries the copyright line in the maker's name, with no entity suffix", () => {
    render(<SiteFooter />);
    const footer = screen.getByTestId("site-footer");
    expect(within(footer).getByTestId("site-copyright").textContent).toBe("© 2026 Wally Works");
    expect(COPYRIGHT).toBe("© 2026 Wally Works");
    expect(footer.textContent).not.toMatch(/LLC|WallyWorks/);
    // The credit line is unchanged beside it.
    expect(within(footer).getByRole("link", { name: /site built by wally works/i })).toBeTruthy();
  });
});

describe("the machine documents (brand-06)", () => {
  function get(path: string) {
    return new Request(`${ORIGIN}${path}`);
  }

  const OPERATOR_BLOCK = [
    "Operated by Wally Works — https://wally.works/?utm_source=agentdistrict&utm_medium=llms — custom CRMs, dashboards, websites, and tools that don't exist yet, built for the small businesses big agencies forget.",
    "A couple of conversations, then a working demo, on us. You only pay once you've seen it work.",
    "Also from Wally Works: Roofmetry — https://roofmetry.com — the workspace for roofing contractors. County verification covers Florida today.",
    "Also from Wally Works: Chaos HQ — https://chaosmanagerhq.com — chores, meals, the calendar and groceries for a family, in one place.",
  ];

  it.each(["/llms.txt", "/llms-full.txt"])(
    "%s carries the short operator block, once, and nothing else about the maker",
    async (path) => {
      const { GET } = (await import(/* @vite-ignore */ `@/app${path}/route`)) as {
        GET: (request: Request) => Promise<Response>;
      };
      const body = await (await GET(get(path))).text();
      const lines = body.split("\n");
      const start = lines.indexOf(OPERATOR_BLOCK[0]);
      expect(start, "operator block present").toBeGreaterThan(-1);
      expect(lines.slice(start, start + OPERATOR_BLOCK.length)).toEqual(OPERATOR_BLOCK);
      // Three to five lines, and the maker named nowhere else in the file.
      expect(OPERATOR_BLOCK.length).toBeGreaterThanOrEqual(3);
      expect(OPERATOR_BLOCK.length).toBeLessThanOrEqual(5);
      expect(lines.filter((line) => /Wally Works|wally\.works/.test(line))).toEqual([
        OPERATOR_BLOCK[0],
        OPERATOR_BLOCK[2],
        OPERATOR_BLOCK[3],
      ]);
      expect(body.match(/Roofmetry/g)).toHaveLength(1);
      expect(body.match(/Chaos HQ/g)).toHaveLength(1);
      // Tools, not AI-first framing; no legal suffix, no city.
      expect(OPERATOR_BLOCK.join(" ")).not.toMatch(/AI-powered|\bAI\b|LLC/);
    },
  );

  it("skill.md stays a protocol, and the agent card's provider stays AgentDistrict", async () => {
    const { GET: skill } = await import("@/app/skill.md/route");
    expect(await (await skill(get("/skill.md"))).text()).not.toMatch(/Wally/);

    const { GET: card } = await import("@/app/.well-known/agent-card.json/route");
    const json = await (await card(get("/.well-known/agent-card.json"))).json();
    expect(json.provider.organization).toBe("AgentDistrict");
  });
});

describe("maker links (batch W)", () => {
  it("are built in one place, tagged with the source and the surface", () => {
    expect(makerUrl("footer")).toBe("https://wally.works/?utm_source=agentdistrict&utm_medium=footer");
    expect(makerUrl("about", "/book")).toBe(
      "https://wally.works/book?utm_source=agentdistrict&utm_medium=about",
    );
    expect(makerUrl("about", "/services")).toBe(
      "https://wally.works/services?utm_source=agentdistrict&utm_medium=about",
    );
    expect(makerUrl("llms")).toContain("utm_medium=llms");
    // The identity stays bare: structured data and metadata name the maker, they are not links.
    expect(MAKER.url).toBe("https://wally.works");
  });

  it("no page or component links the maker's site without going through makerUrl", () => {
    const sources = ["app", "components"].flatMap((dir) => walk(join(ROOT, dir)));
    for (const file of sources) {
      const text = readFileSync(file, "utf8");
      const where = relative(ROOT, file);
      expect(text, where).not.toMatch(/href=\{MAKER\.url\}/);
      expect(text, where).not.toMatch(/["'`]https?:\/\/(www\.)?wally\.works/);
    }
  });
});

describe("/about: work with the makers (batch W)", () => {
  async function renderAbout() {
    const { default: Page } = await import("@/app/(app)/about/page");
    return render(<Page />);
  }

  it("quotes the promise verbatim and books a conversation on the maker's /book page", async () => {
    expect(MAKER_PROMISE).toBe(
      "A couple of conversations, then a working demo, on us. You only pay once you've seen it work.",
    );
    await renderAbout();
    const section = screen.getByTestId("work-with-makers");
    expect(within(section).getByRole("heading", { name: "Work with the makers" })).toBeTruthy();
    expect(within(section).getByTestId("maker-promise").textContent).toBe(MAKER_PROMISE);

    const book = within(section).getByRole("link", { name: /book a conversation/i });
    expect(book.getAttribute("href")).toBe(
      "https://wally.works/book?utm_source=agentdistrict&utm_medium=about",
    );
    expect(book.getAttribute("rel")).toBe("noopener");
  });

  it("lists four service lines verbatim, each linking the maker's /services page", async () => {
    expect(MAKER_SERVICES.map((service) => [service.name, service.line])).toEqual([
      [
        "Custom CRMs",
        "A shared board for every lead, job and callback — built around how your shop actually sells.",
      ],
      [
        "Business dashboards",
        "One screen that pulls your numbers together so the morning starts with answers, not spreadsheets.",
      ],
      [
        "Websites & online stores",
        "A site that does work: customers book, shop or ask for a quote right where they find you.",
      ],
      [
        "Quote & estimating tools",
        "Your price book turned into a calculator — measurements in, a clean draft quote out.",
      ],
    ]);
    await renderAbout();
    const section = screen.getByTestId("work-with-makers");
    for (const service of MAKER_SERVICES) {
      const link = within(section).getByRole("link", { name: new RegExp(service.name) });
      expect(link.textContent).toContain(service.line);
      expect(link.getAttribute("href")).toBe(
        "https://wally.works/services?utm_source=agentdistrict&utm_medium=about",
      );
      expect(link.getAttribute("rel")).toBe("noopener");
    }
  });

  it("tags every maker link on the page, and no other external link", async () => {
    const { container } = await renderAbout();
    const external = [...container.querySelectorAll("a")]
      .map((link) => link.getAttribute("href") ?? "")
      .filter((href) => href.startsWith("http"));
    const maker = external.filter((href) => href.startsWith("https://wally.works"));
    expect(maker.length).toBeGreaterThanOrEqual(7);
    for (const href of maker) {
      expect(new URL(href).searchParams.get("utm_source"), href).toBe("agentdistrict");
      expect(new URL(href).searchParams.get("utm_medium"), href).toBe("about");
    }
    for (const href of external.filter((href) => !href.startsWith("https://wally.works"))) {
      expect(href, href).not.toMatch(/utm_/);
    }
  });

  it("shows the same questions and answers its FAQPage structured data publishes", async () => {
    const { container } = await renderAbout();
    const faq = screen.getByTestId("about-faq");
    const visible = [...faq.querySelectorAll("dt")].map((dt) => [
      dt.textContent,
      dt.nextElementSibling?.textContent,
    ]);

    const scripts = [...container.querySelectorAll('script[type="application/ld+json"]')];
    const nodes = scripts.flatMap(
      (script) => JSON.parse(script.textContent ?? "[]") as Array<Record<string, unknown>>,
    );
    const page = nodes.find((node) => node["@type"] === "FAQPage") as {
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
    };
    expect(page).toBeTruthy();
    expect(page.mainEntity.map((q) => [q.name, q.acceptedAnswer.text])).toEqual(visible);
    expect(visible).toEqual(ABOUT_FAQ.map((item) => [item.question, item.answer]));
    expect(visible.length).toBeGreaterThanOrEqual(3);
    expect(visible.length).toBeLessThanOrEqual(4);

    // True of the running site, in the page's own words.
    const text = JSON.stringify(visible);
    expect(text).toContain("built and operated by Wally Works");
    expect(text).toContain("Runs are simulated unless the agent's owner has configured live runs");
    expect(text).toContain("demo credits, not real money");
    expect(text).toContain("Built on the Treasure Coast");
    expect(text).not.toMatch(/AI-powered|LLC|Port St/);
  });

  it("faqPageSchema builds a Question per item", () => {
    expect(faqPageSchema(ORIGIN, ABOUT_FAQ)).toMatchObject({
      "@type": "FAQPage",
      url: `${ORIGIN}/about`,
      mainEntity: ABOUT_FAQ.map((item) => ({
        "@type": "Question",
        name: item.question,
        acceptedAnswer: { "@type": "Answer", text: item.answer },
      })),
    });
  });
});

describe("the sitemap", () => {
  it("lists /about and the approved legal pages", async () => {
    const { default: sitemap } = await import("@/app/sitemap");
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls).toContain(`${ORIGIN}/about`);
    expect(urls).toContain(`${ORIGIN}/privacy`);
    expect(urls).toContain(`${ORIGIN}/terms`);
  });
});

describe("the legal pages (approved text)", () => {
  it.each([
    ["/privacy", "@/app/(app)/privacy/page"],
    ["/terms", "@/app/(app)/terms/page"],
  ])("%s is indexable and its description no longer says draft", async (_path, module) => {
    const { metadata } = (await import(/* @vite-ignore */ module)) as { metadata: Metadata };
    // No page-level robots: the page inherits the root layout's index, follow.
    expect(metadata.robots).toBeUndefined();
    expect(String(metadata.description)).not.toMatch(/draft|approval/i);
  });

  it("shows a plain last-updated line, with no draft label", () => {
    render(
      <LegalPage title="Privacy" intro={<p>Intro.</p>} sections={[{ heading: "A", body: "B" }]} />,
    );
    const updated = screen.getByTestId("legal-updated");
    expect(updated.textContent).toBe(`Last updated: ${LEGAL_DATE}`);
    expect(updated.querySelector("time")?.getAttribute("dateTime")).toBe(LEGAL_DATE_ISO);
    expect(document.body.textContent).not.toMatch(/draft|awaiting/i);
  });
});
