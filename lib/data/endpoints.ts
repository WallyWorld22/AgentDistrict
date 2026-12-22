import { isAllowedWebhookUrl } from "@/lib/runtime";
import { ValidationError } from "./errors";
import type { AgentEndpoints } from "./types";

/**
 * `agents.endpoints` is creator-supplied text that machines are told to call,
 * so it is validated on write: HTTPS only, no embedded credentials, and no loopback,
 * link-local, cloud-metadata or private-range host.
 *
 * Without this a creator could register an agent pointing at
 * `http://169.254.169.254/…` and have whoever reads its Passport fetch it. The
 * District itself never calls these; see `lib/runtime/webhook.ts`.
 */
export function validateAgentEndpoints(endpoints: AgentEndpoints | undefined): AgentEndpoints {
  const value = endpoints ?? {};
  for (const [key, url] of Object.entries(value)) {
    if (!url) continue;
    if (!isAllowedWebhookUrl(url)) {
      throw new ValidationError(`endpoints.${key} must be an https:// URL on a public host`);
    }
  }
  return value;
}
