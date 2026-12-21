import { promises as dns } from "node:dns";
import type { LookupAddress } from "node:dns";
import { request as httpsRequest } from "node:https";
import type { IncomingMessage } from "node:http";
import { TargetRefused, checkTargetUrl, isForbiddenAddress } from "./guard";

/**
 * Fetching one agent card, defensively.
 *
 * - **Checked where it is dialled.** The request goes through `node:https`
 *   with a `lookup` hook (`guardedLookup`): the socket asks the hook for the
 *   address to connect to, the hook resolves the name, refuses the whole name
 *   if any answer is private or reserved, and hands back exactly the addresses
 *   it checked. There is no second resolution between the check and the
 *   connect, so a DNS-rebinding answer (public for the check, 127.0.0.1 for the
 *   connect) has nowhere to land. `fetch()` could not promise that: it resolves
 *   the name itself, after any check made beforehand. The residual risk is
 *   what any outbound client has: a public address that forwards somewhere it
 *   should not, which is the remote network's to close, not ours.
 * - **Redirects by hand.** `https.request` never follows one. Each `Location`
 *   is resolved against the current URL and put through `checkTargetUrl`, then
 *   its own guarded lookup, before it is requested; at most two hops.
 * - **Bounded.** One five-second deadline covers every hop and the body;
 *   bodies stop at 128 KB (by `Content-Length` when sent, by counting either
 *   way); compressed answers are refused rather than inflated.
 * - **Honest about who is asking.** A `User-Agent` naming the District's
 *   validator and the page it runs on.
 * - **Never echoed.** What comes back is untrusted. Nothing here returns the
 *   raw body to a page: it is parsed as JSON, and only the parsed fields are
 *   ever printed, as text. Error messages never quote it (V8's `JSON.parse`
 *   errors do, so they are dropped).
 */

export const CARD_FETCH_TIMEOUT_MS = 5_000;
export const CARD_MAX_BYTES = 128 * 1024;
export const CARD_MAX_REDIRECTS = 2;

/** A failure the visitor reads. Like `TargetRefused`, it never quotes the response. */
export class CardFetchError extends Error {
  readonly code: string;
  constructor(message: string, code = "CARD_FETCH_FAILED") {
    super(message);
    this.name = "CardFetchError";
    this.code = code;
  }
}

/** One HTTP exchange, as the redirect loop needs it. */
export type Hop = {
  status: number;
  location: string | null;
  contentType: string | null;
  contentLength: number | null;
  contentEncoding: string | null;
  body: AsyncIterable<Uint8Array>;
  /** Drop the connection. Safe to call twice. */
  close(): void;
};

export type Transport = (
  url: URL,
  options: { signal: AbortSignal; userAgent: string },
) => Promise<Hop>;

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = (hostname) => dns.lookup(hostname, { all: true, verbatim: true });

const ADDRESS_REFUSED = (hostname: string) =>
  `${hostname} resolves to a private, loopback or reserved address, so it is not fetched.`;

type LookupCallback = (
  error: NodeJS.ErrnoException | null,
  address: string | LookupAddress[],
  family?: number,
) => void;

/**
 * A `lookup` for `net.connect` that refuses forbidden addresses.
 *
 * Every address the name resolves to must pass `isForbiddenAddress`, not just
 * the first: with `autoSelectFamily` (Node's default) the socket may try any
 * of them.
 */
export function guardedLookup(resolve: Resolver = systemResolver) {
  return (hostname: string, options: { all?: boolean } | number | undefined, callback: LookupCallback) => {
    resolve(hostname).then(
      (addresses) => {
        if (addresses.length === 0) {
          callback(new CardFetchError(`${hostname} does not resolve.`, "ENOTFOUND"), "");
          return;
        }
        if (addresses.some((entry) => isForbiddenAddress(entry.address))) {
          callback(new CardFetchError(ADDRESS_REFUSED(hostname), "ADDRESS_REFUSED"), "");
          return;
        }
        const all = typeof options === "object" && options?.all === true;
        if (all) callback(null, addresses);
        else callback(null, addresses[0]!.address, addresses[0]!.family);
      },
      () => callback(new CardFetchError(`${hostname} does not resolve.`, "ENOTFOUND"), ""),
    );
  };
}

function header(message: IncomingMessage, name: string): string | null {
  const value = message.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** The real transport: one GET over `node:https`, dialled through `guardedLookup`. */
export function httpsTransport(resolve: Resolver = systemResolver): Transport {
  const lookup = guardedLookup(resolve);
  return (url, { signal, userAgent }) =>
    new Promise<Hop>((settle, fail) => {
      const req = httpsRequest(
        {
          protocol: "https:",
          hostname: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: "GET",
          headers: {
            "user-agent": userAgent,
            accept: "application/json",
            "accept-encoding": "identity",
          },
          // No pooled sockets: every request dials, and so looks up, afresh.
          agent: false,
          lookup: lookup as never,
          signal,
        },
        (res) => {
          const length = Number(header(res, "content-length"));
          settle({
            status: res.statusCode ?? 0,
            location: header(res, "location"),
            contentType: header(res, "content-type"),
            contentLength: Number.isFinite(length) && header(res, "content-length") !== null ? length : null,
            contentEncoding: header(res, "content-encoding"),
            body: res,
            close: () => {
              res.destroy();
              req.destroy();
            },
          });
        },
      );
      req.on("error", fail);
      req.end();
    });
}

/* -------------------------------------------------------------------------- */
/* The loop                                                                    */
/* -------------------------------------------------------------------------- */

export type FetchedCard = {
  /** Where the card was finally read from. */
  url: string;
  /** Each URL a redirect moved to, in order. */
  redirects: string[];
  status: number;
  contentType: string | null;
  bytes: number;
  /** The parsed document. Untrusted. */
  json: unknown;
};

function abortReason(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new CardFetchError("The request was cancelled.");
}

/** `promise`, or the abort reason as soon as `signal` fires. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((settle, fail) => {
    const onAbort = () => fail(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        settle(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        fail(error);
      },
    );
  });
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

async function readCapped(hop: Hop, maxBytes: number, signal: AbortSignal): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const iterator = hop.body[Symbol.asyncIterator]();
  for (;;) {
    const next = await raceAbort(iterator.next(), signal);
    if (next.done) break;
    total += next.value.byteLength;
    if (total > maxBytes) {
      throw new CardFetchError(`The card is larger than ${maxBytes / 1024} KB, so it was not read.`, "TOO_LARGE");
    }
    chunks.push(next.value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function parseJson(bytes: Uint8Array): unknown {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new CardFetchError("The response is not UTF-8 text, so it cannot be an agent card.", "NOT_JSON");
  }
  const trimmed = text.replace(/^\uFEFF/, "").trim();
  if (!trimmed) throw new CardFetchError("The response is empty.", "NOT_JSON");
  try {
    return JSON.parse(trimmed);
  } catch {
    // Never the parser's message: V8 quotes the offending text in it.
    throw new CardFetchError(
      trimmed.startsWith("<")
        ? "The response looks like an HTML page, not JSON. Is the card published at this address?"
        : "The response is not valid JSON.",
      "NOT_JSON",
    );
  }
}

/**
 * Fetch and parse the card at `start` (already through `parseTarget`).
 *
 * Throws `TargetRefused` or `CardFetchError`, each with a message for the
 * visitor; anything else is a bug and goes to the caller's error path.
 */
export async function fetchAgentCard(
  start: URL,
  options: {
    transport: Transport;
    userAgent: string;
    timeoutMs?: number;
    maxBytes?: number;
    maxRedirects?: number;
  },
): Promise<FetchedCard> {
  const timeoutMs = options.timeoutMs ?? CARD_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? CARD_MAX_BYTES;
  const maxRedirects = options.maxRedirects ?? CARD_MAX_REDIRECTS;

  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new CardFetchError(`No complete answer within ${timeoutMs / 1000} seconds.`, "TIMEOUT"),
      ),
    timeoutMs,
  );
  const { signal } = controller;

  let current = start;
  const redirects: string[] = [];
  let hop: Hop | null = null;
  try {
    for (;;) {
      checkTargetUrl(current);
      hop = await raceAbort(
        options.transport(current, { signal, userAgent: options.userAgent }),
        signal,
      );

      if (REDIRECT_STATUSES.has(hop.status)) {
        hop.close();
        if (!hop.location) {
          throw new CardFetchError(`The server answered HTTP ${hop.status} with no Location.`);
        }
        if (redirects.length >= maxRedirects) {
          throw new CardFetchError(`More than ${maxRedirects} redirects, so it was not followed further.`);
        }
        let next: URL;
        try {
          next = new URL(hop.location, current);
        } catch {
          throw new CardFetchError("The server redirected to an address that is not a valid URL.");
        }
        next.hash = "";
        try {
          checkTargetUrl(next);
        } catch (error) {
          if (error instanceof TargetRefused) {
            throw new TargetRefused(`A redirect was refused: ${error.message}`);
          }
          throw error;
        }
        redirects.push(next.toString());
        current = next;
        continue;
      }

      if (hop.status !== 200) {
        throw new CardFetchError(`The server answered HTTP ${hop.status}, not 200.`, "HTTP_STATUS");
      }
      const encoding = hop.contentEncoding?.trim().toLowerCase();
      if (encoding && encoding !== "identity") {
        throw new CardFetchError(
          "The server sent a compressed answer although the request asked for none.",
        );
      }
      if (hop.contentLength !== null && hop.contentLength > maxBytes) {
        throw new CardFetchError(`The card is larger than ${maxBytes / 1024} KB, so it was not read.`, "TOO_LARGE");
      }

      const bytes = await readCapped(hop, maxBytes, signal);
      return {
        url: current.toString(),
        redirects,
        status: hop.status,
        contentType: hop.contentType,
        bytes: bytes.byteLength,
        json: parseJson(bytes),
      };
    }
  } catch (error) {
    if (error instanceof TargetRefused || error instanceof CardFetchError) throw error;
    if (signal.aborted) throw abortReason(signal);
    // A refusal raised inside the socket's lookup surfaces as the request's
    // error; Node may hand it on as is or wrapped in a cause.
    const cause = (error as { cause?: unknown })?.cause;
    if (cause instanceof CardFetchError) throw cause;
    throw new CardFetchError(connectionMessage(error, current.hostname));
  } finally {
    clearTimeout(timer);
    hop?.close();
  }
}

/** A sentence for a network failure, from its code alone. */
function connectionMessage(error: unknown, hostname: string): string {
  const code = (error as { code?: string })?.code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return `${hostname} does not resolve.`;
  if (code === "ECONNREFUSED") return `${hostname} refused the connection.`;
  if (code === "ECONNRESET") return `${hostname} dropped the connection.`;
  if (code.startsWith("ERR_TLS") || code.includes("CERT") || code === "DEPTH_ZERO_SELF_SIGNED_CERT") {
    return `${hostname} did not present a valid TLS certificate.`;
  }
  return `Could not fetch the card from ${hostname}.`;
}
