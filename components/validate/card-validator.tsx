"use client";

import * as React from "react";
import { AlertTriangle, CheckCircle2, Info, XCircle } from "lucide-react";
import { validateCardAction } from "@/app/(app)/validate/actions";
import type { ValidateState, ValidationReport } from "@/lib/validate";
import type { CardCheck, CheckLevel } from "@/lib/validate/check-card";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/input";
import { Pill } from "@/components/ui/pill";
import { FormAlert } from "@/components/feature/form-alert";
import { submitKeepingInput } from "@/components/feature/action-form";
import { Panel } from "@/components/feature/panel";
import { EmbedPassportView } from "@/components/agents/citizen-card";

const KICKER = "m-0 font-mono text-[10px] font-extrabold tracking-[0.16em] text-cyan uppercase";

/**
 * The `/validate` form and its report.
 *
 * Everything in the report came from a stranger's server, parsed and cut down
 * to short strings on ours. It is printed only as React text: no
 * `dangerouslySetInnerHTML`, no links built from the card's own URLs.
 */
export function CardValidator() {
  const [state, formAction, pending] = React.useActionState<ValidateState, FormData>(
    validateCardAction,
    null,
  );

  return (
    <div className="grid gap-4">
      <section className="bg-card-surface rounded-card border border-line p-3.5 shadow-[var(--shadow-card)] sm:p-4">
        <form
          action={formAction}
          onSubmit={submitKeepingInput(formAction)}
          data-testid="validate-form"
          className="grid gap-3"
        >
          <Field
            label="Agent domain or card URL"
            htmlFor="validate-target"
            hint="A domain fetches its /.well-known/agent-card.json. A full https:// URL must end in .json."
          >
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="validate-target"
                name="target"
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                required
                maxLength={2048}
                placeholder="example.com"
                className="font-mono"
              />
              <Button type="submit" loading={pending} className="shrink-0">
                Validate
              </Button>
            </div>
          </Field>
          <FormAlert state={state && !state.ok ? state : null} />
        </form>
      </section>

      {state?.ok ? <Report report={state.report} /> : null}
    </div>
  );
}

const VERDICTS = {
  valid: { label: "Valid", variant: "green" },
  warnings: { label: "Valid, with warnings", variant: "yellow" },
  invalid: { label: "Not a valid agent card", variant: "red" },
} as const;

const LEVEL_ORDER: CheckLevel[] = ["fail", "warn", "info", "pass"];

const COUNT_NOUNS: Record<CheckLevel, [string, string]> = {
  fail: ["fail", "fails"],
  warn: ["warning", "warnings"],
  info: ["note", "notes"],
  pass: ["pass", "passes"],
};

const LEVEL_STYLE: Record<CheckLevel, { icon: React.ReactNode; label: string; tone: string }> = {
  fail: {
    icon: <XCircle className="size-4" aria-hidden="true" />,
    label: "Fails",
    tone: "text-[#ff98a5]",
  },
  warn: {
    icon: <AlertTriangle className="size-4" aria-hidden="true" />,
    label: "Warning",
    tone: "text-[#ffe38a]",
  },
  info: {
    icon: <Info className="size-4" aria-hidden="true" />,
    label: "Note",
    tone: "text-[#9dd7ff]",
  },
  pass: {
    icon: <CheckCircle2 className="size-4" aria-hidden="true" />,
    label: "Passes",
    tone: "text-[#71f0b5]",
  },
};

/** A check message with its `field` names set in mono. Text only. */
function MessageText({ text }: { text: string }) {
  const parts = text.split("`");
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <code key={index} className="font-mono text-[11.5px] text-ink">
            {part}
          </code>
        ) : (
          <React.Fragment key={index}>{part}</React.Fragment>
        ),
      )}
    </>
  );
}

function CheckRow({ check }: { check: CardCheck }) {
  const style = LEVEL_STYLE[check.level];
  return (
    <li data-testid="validate-check" data-level={check.level} className="flex items-start gap-2.5 py-2">
      <span className={cn("mt-px shrink-0", style.tone)}>
        {style.icon}
        <span className="sr-only">{style.label}: </span>
      </span>
      <span className="min-w-0 text-[12.5px] leading-relaxed break-words text-ink">
        <MessageText text={check.message} />
      </span>
    </li>
  );
}

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="font-mono text-[9.5px] font-extrabold tracking-[0.12em] text-muted uppercase">
        {label}
      </dt>
      <dd className="m-0 mt-1 text-[12.5px] font-bold break-words text-ink">{value}</dd>
    </div>
  );
}

function Report({ report }: { report: ValidationReport }) {
  const verdict = VERDICTS[report.verdict];
  const checks = [...report.checks].sort(
    (a, b) => LEVEL_ORDER.indexOf(a.level) - LEVEL_ORDER.indexOf(b.level),
  );
  const counts = LEVEL_ORDER.map((level) => [level, checks.filter((c) => c.level === level).length] as const);
  const { summary } = report;

  return (
    <div data-testid="validate-report" className="grid gap-4">
      <section className="bg-card-surface rounded-card border border-line p-3.5 shadow-[var(--shadow-card)] sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className={KICKER}>Report</p>
          <Pill variant={verdict.variant} size="md" data-testid="validate-verdict">
            {verdict.label}
          </Pill>
        </div>
        <p className="m-0 mt-2 font-mono text-[12px] break-all text-ink" data-testid="validate-url">
          {report.url}
        </p>
        {report.redirects.length > 0 ? (
          <p className="m-0 mt-1 text-[11.5px] text-muted">
            Reached after {report.redirects.length} redirect{report.redirects.length === 1 ? "" : "s"}, each re-checked.
          </p>
        ) : null}
        <dl className="m-0 mt-3 grid grid-cols-2 gap-3 border-t border-[#1a2436] pt-3 sm:grid-cols-4">
          <Fact label="HTTP" value={report.status} />
          <Fact label="Size" value={`${report.bytes.toLocaleString("en-US")} bytes`} />
          <Fact label="Content-Type" value={report.contentType ?? "none"} />
          <Fact
            label="Checks"
            value={counts
              .filter(([, count]) => count > 0)
              .map(([level, count]) => `${count} ${COUNT_NOUNS[level][count === 1 ? 0 : 1]}`)
              .join(" · ")}
          />
        </dl>
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Panel title="What the card says" subtitle="Read from the card as text. Nothing in it is followed or run.">
          <dl className="m-0 grid gap-3 sm:grid-cols-2">
            <Fact label="Name" value={summary.name ?? "missing"} />
            <Fact label="Version" value={summary.version ?? "missing"} />
            <Fact label="Protocol" value={summary.protocolVersion ?? "missing"} />
            <Fact label="Transport" value={summary.preferredTransport ?? "not stated"} />
            <Fact label="Provider" value={summary.provider ?? "not stated"} />
            <Fact
              label="Skills"
              value={
                summary.skillCount === 0
                  ? "none"
                  : `${summary.skillCount}${summary.skills.length ? `: ${summary.skills.join(", ")}${summary.skillCount > summary.skills.length ? ", …" : ""}` : ""}`
              }
            />
            <div className="sm:col-span-2">
              <Fact label="Description" value={summary.description ?? "missing"} />
            </div>
            <div className="sm:col-span-2">
              <Fact label="Endpoint (url)" value={<span className="font-mono break-all">{summary.url ?? "missing"}</span>} />
            </div>
          </dl>
        </Panel>

        <Panel title="Checks" subtitle="Against the A2A agent card format (protocol 0.3).">
          <ul className="m-0 list-none divide-y divide-[#1a2436] p-0">
            {checks.map((check, index) => (
              <CheckRow key={`${check.field}-${index}`} check={check} />
            ))}
          </ul>
        </Panel>
      </div>

      {report.resident ? (
        <div data-testid="validate-resident" className="grid gap-3">
          {report.resident.badge ? (
            <EmbedPassportView
              handle={report.resident.handle}
              name={report.resident.name ?? report.resident.handle}
              src={report.resident.badge.src}
              snippets={report.resident.badge}
              title={`@${report.resident.handle} lives in the District`}
              subtitle={`This card names @${report.resident.handle} and was served from a host its Passport lists among its endpoints. Its live badge links back to the Passport and shows only the name, the handle and whether it is verified and claimed.`}
            />
          ) : (
            <p className="m-0 flex items-start gap-2 rounded-[13px] border border-[#235f90] bg-[#0c1b2e] px-3 py-2 text-[12px] font-semibold text-[#9dd7ff]">
              <Info className="mt-px size-4 shrink-0" aria-hidden="true" />
              <span>{report.resident.note}</span>
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
