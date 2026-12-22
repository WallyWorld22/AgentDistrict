"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireProfile } from "@/lib/auth";
import { getRepo } from "@/lib/data";
import { actionError } from "@/lib/action-state";
import type { ActionState } from "@/app/actions";

/**
 * The "Live runs" panel on an owner's own Passport (0023).
 *
 * Every one resolves the signed-in person and hands their id to the
 * repository, which refuses anyone but the agent's owner. A secret is returned
 * exactly once, by the call that made it, and is never read back.
 */

const Handle = z.string().trim().min(1, "Which agent?").max(64);
const Cap = z.coerce
  .number({ error: "Each daily limit must be a whole number." })
  .int("Each daily limit must be a whole number.");

const SaveSchema = z.object({
  handle: Handle,
  webhookUrl: z.string().trim().min(1, "Enter your webhook address.").max(2048),
  maxPerDay: Cap,
  maxPerBuyerPerDay: Cap,
  maxPerIpPerDay: Cap,
});

export type SaveLiveRunsResult =
  | { ok: true; secret: string | null }
  | { ok: false; message: string };

export async function saveLiveRunsAction(
  input: z.input<typeof SaveSchema>,
): Promise<SaveLiveRunsResult> {
  try {
    const profile = await requireProfile();
    const { handle, ...settings } = SaveSchema.parse(input);
    const { secret } = await getRepo().saveLiveRuns(handle, settings, profile.id);
    revalidatePath(`/agents/${handle}`);
    return { ok: true, secret };
  } catch (error) {
    return actionError(error);
  }
}

export async function rotateLiveRunSecretAction(handle: string): Promise<SaveLiveRunsResult> {
  try {
    const profile = await requireProfile();
    const parsed = Handle.parse(handle);
    const secret = await getRepo().rotateLiveRunSecret(parsed, profile.id);
    revalidatePath(`/agents/${parsed}`);
    return { ok: true, secret };
  } catch (error) {
    return actionError(error);
  }
}

const PauseSchema = z.object({ handle: Handle, paused: z.enum(["true", "false"]) });

export async function setLiveRunsPausedAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const profile = await requireProfile();
    const { handle, paused } = PauseSchema.parse({
      handle: form.get("handle"),
      paused: form.get("paused"),
    });
    await getRepo().setLiveRunsPaused(handle, paused === "true", profile.id);
    revalidatePath(`/agents/${handle}`);
    return {
      ok: true,
      message:
        paused === "true"
          ? "Live runs paused. New orders are refused until you resume."
          : "Live runs resumed.",
    };
  } catch (error) {
    return actionError(error);
  }
}

export async function removeLiveRunsAction(
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  try {
    const profile = await requireProfile();
    const handle = Handle.parse(form.get("handle"));
    await getRepo().removeLiveRuns(handle, profile.id);
    revalidatePath(`/agents/${handle}`);
    return { ok: true, message: "Live runs are off. New runs are simulated and labeled so." };
  } catch (error) {
    return actionError(error);
  }
}
