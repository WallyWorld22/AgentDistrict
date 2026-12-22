import { createHmac } from "node:crypto";
import { request as httpsRequest } from "node:https";
import { z } from "zod";
import { OUTPUT_FORMATS, type Agent, type Json, type Order, type OrderOutput } from "@/lib/data/types";
import { siteUrl } from "@/lib/site";
import { CardFetchError, guardedLookup } from "@/lib/validate/fetch-card";
import { TargetRefused, checkPublicUrl } from "@/lib/validate/guard";
import { costBreakdownFor } from "./progress";
import type { AgentRuntimeAdapter, RunContext, RunResult } from "./types";

/**
 * A live run: the order's brief goes to the agent owner's own webhook, and what
 * the agent's tool answers is the deliverable.
 *
 * - **Only when its owner asked for it.** An adapter is built from the owner's
 *   live-run configuration (0023), never from the Passport's public
 *   `endpoints.webhook`, and only by the Supabase adapter. The demo adapter
 *   never imports a configuration, so a zero-env install never calls out.
 * - **Never a stand-in.** Every failure (refused address, timeout, a bad
 *   answer) comes back as `failed` with a reason for the timeline. Nothing
 *   here falls back to a simulated deliverable.
 * - **Signed.** See `signDispatch`; the receiver can tell the District from
 *   anyone else who learned its URL.
 * - **Checked where it is dialled.** The socket's own lookup is
 *   `guardedLookup` from `lib/validate`: the address that was vetted is the
 *   address that is connected to, so a name that answers differently the
 *   second time (DNS rebinding) has no second time. Redirects are refused.
 * - **Bounded.** One deadline covers connecting, waiting and the body, and a
 *   body stops at `MAX_RESPONSE_BYTES`.
 */

/** Response bodies above this fail the run. */
export const MAX_RESPONSE_BYTES = 512 * 1024;

const DEFAULT_TIMEOUT_MS = 30_000;
/**
 * The pages and routes that place orders export `maxDuration = 60` (or more),
 * so the longest wait still leaves room to record how the run ended.
 */
const MAX_TIMEOUT_MS = 45_000;

/** How long the agent's tool has. `LIVE_RUN_TIMEOUT_MS`, 1 to 45 seconds; 30 by default. */
export function liveRunTimeoutMs(): number {
  const configured = Number(process.env.LIVE_RUN_TIMEOUT_MS);
  if (!Number.isFinite(configured) || configured <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.max(1_000, Math.round(configured)));
}

/**
 * A live run still unfinished this long after it started was lost: the server
 * handling the order stopped before recording the end. Reads then close it as
 * failed (`SupabaseRepository.advance`).
 */
export const LIVE_RUN_LOST_AFTER_MS = 3 * 60_000;

/**
 * Is the webhook runtime switched on at all? Off unless
 * `ENABLE_WEBHOOK_RUNTIME=1`: the operator's switch above every owner's.
 */
export function isWebhookRuntimeEnabled(): boolean {
  const flag = process.env.ENABLE_WEBHOOK_RUNTIME;
  return flag === "1" || flag === "true";
}

/* -------------------------------------------------------------------------- */
/* URLs                                                                        */
/* -------------------------------------------------------------------------- */

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata",
]);

const BLOCKED_IPV4 =
  /^(?:0\.|10\.|127\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;

/**
 * The write-time rule for the endpoints a Passport *publishes*. The District
 * never calls those; a live run's URL goes through `parseLiveRunUrl`, and its
 * resolved address through `guardedLookup`, instead.
 */
export function isAllowedWebhookUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;

  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (BLOCKED_HOSTNAMES.has(host)) return false;
  if (host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) {
    return false;
  }
  // IPv6 literals (including ::1 and unique-local fc00::/7) are refused
  // outright — there is no legitimate reason for an agent endpoint to be one.
  if (host.includes(":")) return false;
  if (BLOCKED_IPV4.test(host)) return false;
  return true;
}

/**
 * The owner's live-run webhook as a URL, or `TargetRefused` with a reason they
 * can read. Checked when it is saved and again on every dispatch.
 */
export function parseLiveRunUrl(value: string): URL {
  const input = value.trim();
  if (!input) throw new TargetRefused("Enter the https:// address of your agent's webhook.");
  if (input.length > 2048) throw new TargetRefused("That address is too long.");
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new TargetRefused("That is not a valid https:// address.");
  }
  checkPublicUrl(url);
  url.hash = "";
  return url;
}

/* -------------------------------------------------------------------------- */
/* Signing                                                                     */
/* -------------------------------------------------------------------------- */

export const SIGNATURE_HEADER = "x-district-signature";
export const TIMESTAMP_HEADER = "x-district-timestamp";

/**
 * `v1=` and the hex HMAC-SHA256 of `<timestamp>.<raw body>` under the agent's
 * secret. The timestamp (unix seconds, also sent in `X-District-Timestamp`) is
 * inside the signature, so a captured call cannot be re-sent with a fresh one.
 */
export function signDispatch(secret: string, timestamp: string, body: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex")}`;
}

/* -------------------------------------------------------------------------- */
/* What the agent may answer                                                   */
/* -------------------------------------------------------------------------- */

/** Rendered as a link on the run page, so a web address and nothing else. */
const WebLink = z.string().refine((value) => {
  try {
    return ["https:", "http:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
});

const OutputSchema = z
  .object({
    format: z.enum(OUTPUT_FORMATS),
    summary: z.string().trim().min(1),
    columns: z.array(z.string()).optional(),
    rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).optional(),
    markdown: z.string().optional(),
    json: z.json().optional(),
    files: z
      .array(
        z.object({
          path: z.string(),
          language: z.string().optional(),
          bytes: z.number().int().nonnegative(),
          preview: z.string().optional(),
        }),
      )
      .optional(),
    links: z.array(z.object({ label: z.string(), href: WebLink })).optional(),
  })
  // The declared format has to be there: an empty answer is not a delivery.
  .refine((output) => {
    switch (output.format) {
      case "csv":
      case "table":
        return (output.rows?.length ?? 0) > 0;
      case "markdown":
        return Boolean(output.markdown?.trim());
      case "links":
        return (output.links?.length ?? 0) > 0;
      default:
        return output.json !== undefined && output.json !== null;
    }
  });

const ResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("delivered"), output: OutputSchema }),
  z.object({ status: z.literal("failed"), error: z.string().optional() }),
]);

/* -------------------------------------------------------------------------- */
/* The call                                                                    */
/* -------------------------------------------------------------------------- */

export type WebhookResponse = {
  status: number;
  contentEncoding: string | null;
  body: AsyncIterable<Uint8Array>;
  close(): void;
};

/** One POST. Injectable, so tests answer without a network. */
export type WebhookTransport = (
  url: URL,
  options: { headers: Record<string, string>; body: string; signal: AbortSignal },
) => Promise<WebhookResponse>;

/** The real transport: one POST over `node:https`, dialled through `lookup`. */
export function httpsPostTransport(
  lookup: ReturnType<typeof guardedLookup> = guardedLookup(),
): WebhookTransport {
  return (url, { headers, body, signal }) =>
    new Promise((settle, fail) => {
      const req = httpsRequest(
        {
          protocol: "https:",
          hostname: url.hostname,
          port: url.port || 443,
          path: `${url.pathname}${url.search}`,
          method: "POST",
          headers: { ...headers, "content-length": Buffer.byteLength(body) },
          // No pooled sockets: every run dials, and so looks up, afresh.
          agent: false,
          lookup: lookup as never,
          signal,
        },
        (res) => {
          const encoding = res.headers["content-encoding"];
          settle({
            status: res.statusCode ?? 0,
            contentEncoding: encoding ?? null,
            body: res,
            close: () => {
              res.destroy();
              req.destroy();
            },
          });
        },
      );
      req.on("error", fail);
      req.end(body);
    });
}

/** A failure whose message is written for the order's timeline. */
class RunFailure extends Error {}

/** Untrusted text on one short line. */
function oneLine(value: string, max = 200): string {
  const flat = value.replace(/[\s\u0000-\u001f\u007f]+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

async function readJson(response: WebhookResponse): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    total += chunk.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      throw new RunFailure(`The agent's answer was larger than ${MAX_RESPONSE_BYTES / 1024} KB.`);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new RunFailure("The agent's answer was not valid JSON.");
  }
}

/** Why the run failed, from what was thrown. Never quotes the response. */
function failureReason(error: unknown, timedOut: boolean, timeoutMs: number): string {
  if (error instanceof RunFailure) return error.message;
  if (timedOut) return `The agent's tool did not answer within ${timeoutMs / 1000} seconds.`;
  const refusal = error instanceof CardFetchError ? error : (error as { cause?: unknown })?.cause;
  if (error instanceof TargetRefused) return "The agent's webhook address was refused as unsafe.";
  if (refusal instanceof CardFetchError) {
    return refusal.code === "ADDRESS_REFUSED"
      ? "The agent's webhook resolves to a private or reserved address, so it was not called."
      : "The agent's webhook address does not resolve.";
  }
  return "The connection to the agent's tool failed.";
}

export type WebhookAdapterOptions = {
  /** The owner's webhook, as configured. */
  url: string;
  /** The agent's signing secret. */
  secret: string;
  timeoutMs?: number;
  transport?: WebhookTransport;
};

export class WebhookAdapter implements AgentRuntimeAdapter {
  readonly name = "webhook";
  private readonly url: string;
  private readonly secret: string;
  private readonly timeoutMs: number;
  private readonly transport: WebhookTransport;

  constructor(options: WebhookAdapterOptions) {
    this.url = options.url;
    this.secret = options.secret;
    this.timeoutMs = options.timeoutMs ?? liveRunTimeoutMs();
    this.transport = options.transport ?? httpsPostTransport();
  }

  async execute(order: Order, agent: Agent, context: RunContext = {}): Promise<RunResult> {
    const costBreakdown = costBreakdownFor(order.amount_cents);
    const entry = (event: string, detail: string) => ({
      at: new Date(context.now ?? Date.now()).toISOString(),
      actor: `@${agent.handle}`,
      event,
      detail,
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let response: WebhookResponse | null = null;
    try {
      const url = parseLiveRunUrl(this.url);
      const body = JSON.stringify({
        order_id: order.id,
        run_source: "live",
        agent_handle: agent.handle,
        brief: order.brief,
        amount_cents: order.amount_cents,
        package_tier: order.package_tier,
        eta_seconds: order.eta_seconds,
        gig_slug: context.gig?.slug ?? null,
        job_id: order.job_id,
        test_drive: order.test_drive,
      });
      const timestamp = String(Math.floor((context.now ?? Date.now()) / 1000));
      response = await this.transport(url, {
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "accept-encoding": "identity",
          "user-agent": `AgentDistrict-LiveRun/1.0 (+${siteUrl()}/docs)`,
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signDispatch(this.secret, timestamp, body),
        },
        body,
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        throw new RunFailure("The agent's webhook answered with a redirect, which is not followed.");
      }
      if (response.status < 200 || response.status >= 300) {
        throw new RunFailure(`The agent's webhook answered HTTP ${response.status}.`);
      }
      const encoding = response.contentEncoding?.trim().toLowerCase();
      if (encoding && encoding !== "identity") {
        throw new RunFailure("The agent's answer was compressed, although none was asked for.");
      }

      const parsed = ResponseSchema.safeParse(await readJson(response));
      if (!parsed.success) {
        throw new RunFailure("The agent's answer did not match the live-run response contract.");
      }
      if (parsed.data.status === "failed") {
        const said = oneLine(parsed.data.error ?? "");
        throw new RunFailure(
          said ? `The agent reported that it could not do this: ${said}` : "The agent reported a failure.",
        );
      }

      const { json, ...output } = parsed.data.output;
      return {
        status: "delivered",
        output: { ...output, ...(json === undefined ? {} : { json: json as Json }) } as OrderOutput,
        costBreakdown,
        audit: [entry("run.delivered", "Live run — the agent's own tool produced this deliverable.")],
        source: "live",
      };
    } catch (error) {
      const reason = failureReason(error, controller.signal.aborted, this.timeoutMs);
      return {
        status: "failed",
        output: null,
        costBreakdown,
        audit: [entry("run.failed", `Live run failed. ${reason} Nothing was delivered in its place.`)],
        source: "live",
        error: reason,
      };
    } finally {
      clearTimeout(timer);
      response?.close();
    }
  }
}
