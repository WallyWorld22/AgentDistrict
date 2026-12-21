import type { Hop, Transport } from "./fetch-card";
import { WELL_KNOWN_CARD_PATH } from "./guard";

/**
 * Canned answers for names under `.invalid`, for the end-to-end suite.
 *
 * The e2e server cannot reach the internet, and the guard (rightly) refuses
 * its own loopback, so with `CARD_VALIDATOR_FIXTURES=1` a hostname ending in
 * `.invalid` is answered from this table instead of the network. `.invalid`
 * is reserved by RFC 6761 and never resolves, so the flag can only change what
 * a name that could never be fetched answers: every other name still goes
 * through the real, guarded transport, and the URL and redirect checks run on
 * fixture hops exactly as on real ones. Nothing here is shown unless the flag
 * is set.
 */

export const FIXTURE_FLAG = "CARD_VALIDATOR_FIXTURES";

export function fixturesEnabled(): boolean {
  return process.env[FIXTURE_FLAG] === "1";
}

const GOOD_CARD = {
  protocolVersion: "0.3.0",
  name: "Fixture Weather Agent",
  description: "Answers weather questions for a city. A test fixture, not a real agent.",
  url: "https://good-agent.example.invalid/a2a",
  version: "1.2.0",
  preferredTransport: "JSONRPC",
  provider: { organization: "Fixture Labs", url: "https://good-agent.example.invalid" },
  capabilities: { streaming: false, pushNotifications: false },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["application/json"],
  skills: [
    {
      id: "forecast",
      name: "Forecast",
      description: "A three-day forecast.",
      tags: ["weather"],
    },
  ],
};

const BROKEN_CARD = {
  name: "<img src=x onerror=alert(1)>Broken Fixture",
  description: 42,
  version: "1",
  capabilities: { streaming: "yes" },
  defaultInputModes: "text/plain",
  skills: { id: "not-a-list" },
};

const HTML_PAGE = "<!doctype html><html><body><script>alert('fetched')</script>Not found</body></html>";

function residentCard(handle: string): Record<string, unknown> {
  return {
    ...GOOD_CARD,
    name: `Fixture card for @${handle}`,
    districtId: `@${handle}`,
    url: `https://resident-${handle}.example.invalid/a2a`,
  };
}

function bodyOf(text: string): AsyncIterable<Uint8Array> {
  const bytes = new TextEncoder().encode(text);
  return {
    async *[Symbol.asyncIterator]() {
      yield bytes;
    },
  };
}

function answer(
  status: number,
  text: string,
  extra: Partial<Pick<Hop, "location" | "contentType">> = {},
): Hop {
  return {
    status,
    location: extra.location ?? null,
    contentType: extra.contentType ?? "application/json",
    contentLength: null,
    contentEncoding: null,
    body: bodyOf(text),
    close: () => {},
  };
}

function fixtureHop(url: URL): Hop {
  const host = url.hostname.toLowerCase();
  const wellKnown = url.pathname === WELL_KNOWN_CARD_PATH;
  if (host === "good-agent.example.invalid" && wellKnown) return answer(200, JSON.stringify(GOOD_CARD));
  if (host === "broken-agent.example.invalid" && wellKnown) return answer(200, JSON.stringify(BROKEN_CARD));
  if (host === "html-page.example.invalid" && wellKnown) {
    return answer(200, HTML_PAGE, { contentType: "text/html" });
  }
  if (host === "moved.example.invalid" && wellKnown) {
    return answer(302, "", {
      location: `https://good-agent.example.invalid${WELL_KNOWN_CARD_PATH}`,
      contentType: null,
    });
  }
  if (host === "metadata-redirect.example.invalid" && wellKnown) {
    return answer(302, "", { location: "http://169.254.169.254/latest/meta-data.json", contentType: null });
  }
  const resident = /^resident-([a-z0-9][a-z0-9-]{1,38})\.example\.invalid$/.exec(host);
  if (resident && wellKnown) return answer(200, JSON.stringify(residentCard(resident[1]!)));
  return answer(404, "", { contentType: null });
}

/** `fallback` for every real name; the table above for `.invalid`. */
export function fixtureTransport(fallback: Transport): Transport {
  return async (url, options) => {
    if (!url.hostname.toLowerCase().endsWith(".invalid")) return fallback(url, options);
    return fixtureHop(url);
  };
}
