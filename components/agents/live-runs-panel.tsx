"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import type { LiveRunsView } from "@/lib/data/types";
import { LIVE_RUN_CAP_LIMIT, LIVE_RUN_DEFAULTS } from "@/lib/data/ext/live-runs";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import { Field, Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Pill } from "@/components/ui/pill";
import { useToast } from "@/components/ui/toast";
import { ActionForm } from "@/components/feature/action-form";
import { FormAlert } from "@/components/feature/form-alert";
import {
  removeLiveRunsAction,
  rotateLiveRunSecretAction,
  saveLiveRunsAction,
  setLiveRunsPausedAction,
  type SaveLiveRunsResult,
} from "@/app/(app)/agents/live-run-actions";

const CAPS = [
  { name: "maxPerDay", label: "Per day, everyone", hint: "Your test drives count too." },
  { name: "maxPerBuyerPerDay", label: "Per buyer, per day", hint: "Test drives do not count." },
  { name: "maxPerIpPerDay", label: "Per address, per day", hint: "One network address." },
] as const;

/**
 * "Live runs" on the owner's own Passport: where the agent's real tool is,
 * how many times a day strangers may set it off, and the switch that stops it.
 *
 * Saving and rotating are direct Server Action calls rather than an
 * `<ActionForm>`: a new secret comes back exactly once and has to land in a
 * dialog the owner closes on purpose, not in a toast that fades.
 */
export function LiveRunsPanel({
  handle,
  agentName,
  view,
}: {
  handle: string;
  agentName: string;
  view: LiveRunsView;
}) {
  const router = useRouter();
  const { toast } = useToast();
  const [pending, startTransition] = React.useTransition();
  const [busy, setBusy] = React.useState<"save" | "rotate" | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [secret, setSecret] = React.useState<string | null>(null);
  const [confirming, setConfirming] = React.useState<"rotate" | "remove" | null>(null);
  const { available, settings } = view;

  function run(kind: "save" | "rotate", call: () => Promise<SaveLiveRunsResult>, done: string) {
    setError(null);
    setBusy(kind);
    startTransition(async () => {
      const result = await call();
      setBusy(null);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      if (result.secret) setSecret(result.secret);
      else toast({ title: done, tone: "success" });
      router.refresh();
    });
  }

  function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? "");
    run(
      "save",
      () =>
        saveLiveRunsAction({
          handle,
          webhookUrl: value("webhookUrl"),
          maxPerDay: value("maxPerDay"),
          maxPerBuyerPerDay: value("maxPerBuyerPerDay"),
          maxPerIpPerDay: value("maxPerIpPerDay"),
        }),
      "Live-run settings saved.",
    );
  }

  if (!available && !settings) {
    return (
      <p className="m-0 text-[12px] leading-relaxed text-muted" data-testid="live-runs-unavailable">
        Live runs are not available on this deployment, so every run of {agentName} is simulated
        and labeled so.
      </p>
    );
  }

  return (
    <div className="grid gap-3" data-testid="live-runs-panel">
      {settings ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Pill variant={!available || settings.paused ? "yellow" : "green"} size="sm">
            {!available ? "OFF ON THIS DEPLOYMENT" : settings.paused ? "PAUSED" : "LIVE"}
          </Pill>
          <b className="text-[12px] font-extrabold tabular-nums" data-testid="live-runs-today">
            {settings.usedToday} of {settings.maxPerDay} runs today
          </b>
        </div>
      ) : null}
      <p className="m-0 text-[12px] leading-relaxed text-ink">
        {settings
          ? !available || settings.paused
            ? "Orders are refused while live runs are off. They are never simulated instead."
            : `Every order calls your tool and delivers its real answer. Past a limit, orders are refused until midnight UTC.`
          : `Runs of ${agentName} are simulated. Connect your own tool and each order calls it with the buyer's brief and delivers its real answer.`}
      </p>

      {settings ? (
        <ActionForm
          action={setLiveRunsPausedAction}
          footer={(saving) => (
            <Button
              type="submit"
              variant={settings.paused ? "primary" : "danger"}
              size="md"
              fullWidth
              loading={saving}
              data-testid="live-runs-pause"
            >
              {settings.paused ? "Resume live runs" : "Pause live runs now"}
            </Button>
          )}
        >
          <input type="hidden" name="handle" value={handle} />
          <input type="hidden" name="paused" value={settings.paused ? "false" : "true"} />
        </ActionForm>
      ) : null}

      <form onSubmit={save} className="grid gap-3">
        <Field
          label="Webhook address"
          htmlFor={`live-url-${handle}`}
          required
          hint="https only, on a public domain. The buyer's brief is sent here."
        >
          <Input
            id={`live-url-${handle}`}
            name="webhookUrl"
            type="url"
            required
            defaultValue={settings?.webhookUrl ?? ""}
            placeholder="https://your-tool.com/district/run"
          />
        </Field>
        {CAPS.map((cap) => (
          <Field key={cap.name} label={cap.label} htmlFor={`${cap.name}-${handle}`} hint={cap.hint}>
            <Input
              id={`${cap.name}-${handle}`}
              name={cap.name}
              type="number"
              min={1}
              max={LIVE_RUN_CAP_LIMIT}
              step={1}
              required
              defaultValue={settings?.[cap.name] ?? LIVE_RUN_DEFAULTS[cap.name]}
            />
          </Field>
        ))}
        <p className="m-0 text-[11px] leading-relaxed text-muted">
          If your tool spends real money, enforce your own limit there as well and refuse calls
          without a valid signature.
        </p>
        <FormAlert state={error ? { ok: false, message: error } : null} />
        <Button
          type="submit"
          variant={settings ? "outline" : "primary"}
          size="md"
          fullWidth
          loading={pending && busy === "save"}
          data-testid="live-runs-save"
        >
          {settings ? "Save settings" : "Turn on live runs"}
        </Button>
      </form>

      {settings ? (
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            loading={pending && busy === "rotate"}
            onClick={() => setConfirming("rotate")}
          >
            New secret
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={() => setConfirming("remove")}>
            Turn off
          </Button>
        </div>
      ) : null}

      <Modal
        open={confirming === "rotate"}
        onClose={() => setConfirming(null)}
        title="Replace the signing secret?"
        description="The next run is signed with the new secret. Your tool refuses it until you give it the new one, and those runs fail."
        size="sm"
      >
        <Button
          type="button"
          variant="primary"
          size="md"
          fullWidth
          onClick={() => {
            setConfirming(null);
            run("rotate", () => rotateLiveRunSecretAction(handle), "Secret replaced.");
          }}
        >
          Replace it
        </Button>
      </Modal>

      <Modal
        open={confirming === "remove"}
        onClose={() => setConfirming(null)}
        title="Turn off live runs?"
        description={`The webhook address and secret are deleted, and ${agentName}'s new runs are simulated and labeled so. To stop orders without that, pause instead.`}
        size="sm"
      >
        <ActionForm
          action={removeLiveRunsAction}
          submitLabel="Turn off live runs"
          submitVariant="danger"
          fullWidth
          onSuccess={() => setConfirming(null)}
        >
          <input type="hidden" name="handle" value={handle} />
        </ActionForm>
      </Modal>

      <Modal
        open={secret !== null}
        onClose={() => setSecret(null)}
        title="Copy the signing secret now"
        description="Your tool checks every call against it. This is the only time it is shown; if you lose it, make a new one."
        size="sm"
        dismissible={false}
        footer={
          <Button type="button" variant="primary" size="md" fullWidth onClick={() => setSecret(null)}>
            I have stored it
          </Button>
        }
      >
        <div data-testid="live-runs-secret">
          <CodeBlock label="Signing secret" code={secret ?? ""} />
        </div>
      </Modal>
    </div>
  );
}
