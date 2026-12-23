"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { RATE_BUDGETS, spendBudget } from "@/app/api/_lib/rate-limit";
import { requireProfile } from "@/lib/auth";
import { getRepo } from "@/lib/data";
import { publicErrorBody, toDistrictError } from "@/lib/data/errors";
import { OwnerRadioCommand, type View } from "@/lib/data/ext/radio";

export async function radioAction(
  id: string,
  input: unknown,
): Promise<{ view: View } | { error: string }> {
  const parsed = OwnerRadioCommand.safeParse(input);
  if (!parsed.success || !z.string().uuid().safeParse(id).success)
    return { error: "Check the handle, quantity or reply." };
  try {
    const repo = getRepo();
    const profile = await requireProfile(repo);
    const cmd = parsed.data;
    spendBudget(
      { headers: await headers() },
      cmd.op === "poll" ? RATE_BUDGETS.radioPoll : RATE_BUDGETS.radioWrite,
    );
    // A fresh session and the adapter's ownership check cover every action, including polling.
    return { view: await repo.radio(profile.id, id, cmd) };
  } catch (error) {
    const e = toDistrictError(error);
    return {
      error:
        e.code === "internal"
          ? "Radio is unavailable. The local simulator still works."
          : publicErrorBody(e).message,
    };
  }
}
