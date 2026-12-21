"use server";

import { headers } from "next/headers";
import { RATE_BUDGETS, spendBudget } from "@/app/api/_lib/rate-limit";
import { getRepo } from "@/lib/data";
import { RateLimitError, reportInternalError } from "@/lib/data/errors";
import { requestOrigin } from "@/lib/site";
import { validateAgentCard, validatorUserAgent, type ValidateState } from "@/lib/validate";
import { httpsTransport } from "@/lib/validate/fetch-card";
import { fixtureTransport, fixturesEnabled } from "@/lib/validate/fixtures";

/**
 * The `/validate` form: fetch and check one agent card.
 *
 * Open to anyone, signed in or not, and it writes nothing: no account, no
 * row, no log of what was asked. What it spends is one unit of the
 * `cardValidate` budget for the caller's address, before any parsing or
 * fetching, so a refused URL costs the same as a fetched one and the form
 * cannot be used as a free probe loop.
 */
export async function validateCardAction(
  _prev: ValidateState,
  form: FormData,
): Promise<ValidateState> {
  const requestHeaders = await headers();
  try {
    spendBudget({ headers: requestHeaders }, RATE_BUDGETS.cardValidate);
  } catch (error) {
    if (error instanceof RateLimitError) return { ok: false, message: error.message };
    throw error;
  }

  const raw = form.get("target");
  const origin = requestOrigin(requestHeaders);
  const real = httpsTransport();
  try {
    return await validateAgentCard(typeof raw === "string" ? raw : "", {
      transport: fixturesEnabled() ? fixtureTransport(real) : real,
      userAgent: validatorUserAgent(origin),
      districtOrigin: origin,
      findAgent: (handle) => getRepo().getAgentByHandle(handle),
    });
  } catch (error) {
    reportInternalError("validate", error);
    return { ok: false, message: "Something went wrong while checking that card. Try again." };
  }
}
