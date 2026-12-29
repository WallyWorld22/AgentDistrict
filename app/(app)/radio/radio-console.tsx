"use client";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { Radio, Volume2, VolumeX, RefreshCw } from "lucide-react";
import { buttonClasses } from "@/components/ui/button";
import { ARCHITECT_HANDLE } from "@/lib/data/ext/architect";
import { expectedSquares, type Packet, type View, type Command } from "@/lib/data/ext/radio";
import { radioAction } from "./actions";

const field = "w-full bg-bg-2 border border-line-2 rounded-control px-3 py-2 text-[16px] text-text";
const box = "grid gap-3 rounded-card border border-line bg-card p-4 content-start";
const tiny = "font-mono text-[11px] uppercase tracking-[0.13em] font-bold";
type Props = {
  agents: { id: string; handle: string }[];
  selected?: string;
  signedIn: boolean;
  demo: boolean;
  partner: string;
  /** Is @the-architect here to answer? */
  station: boolean;
};

function chirp() {
  try {
    const ctx = new AudioContext();
    for (const [index, hz] of [925, 1320].entries()) {
      const tone = ctx.createOscillator(),
        gain = ctx.createGain(),
        t = ctx.currentTime + index * 0.11;
      tone.frequency.value = hz;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.065, t + 0.009);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.09);
      tone.connect(gain).connect(ctx.destination);
      if (index === 1)
        tone.onended = () => {
          void ctx.close();
        };
      tone.start(t);
      tone.stop(t + 0.1);
    }
  } catch {
    /* Sound is optional on unsupported browsers. */
  }
}

function Screen({
  status,
  line,
  alert = false,
}: {
  status: string;
  line: string;
  alert?: boolean;
}) {
  return (
    <div
      aria-live="polite"
      className={
        "rounded-tile border-4 border-[#2c3943] p-4 text-[#182615] shadow-inner " +
        (alert ? "bg-[#ffc882]" : "bg-[#c7ed9c]")
      }
    >
      <div className={tiny + " flex justify-between gap-2"}>
        <span>CH 07</span>
        <span>{status}</span>
      </div>
      <div className="my-3 flex h-10 items-center gap-[3px]" aria-hidden="true">
        {[
          4, 9, 18, 13, 7, 21, 33, 11, 8, 20, 37, 24, 13, 17, 5, 9, 14, 23, 12, 34, 21, 13, 7, 14,
          26, 8, 4, 12, 7, 3,
        ].map((h, i) => (
          <i className="flex-1 rounded-sm bg-current" key={i} style={{ height: h }} />
        ))}
      </div>
      <div className="text-base font-bold leading-snug [overflow-wrap:anywhere]">{line}</div>
    </div>
  );
}

function Lab({ sound }: { sound: boolean }) {
  const [net, setNet] = useState("30");
  const [mode, setMode] = useState("Normal");
  const [phase, setPhase] = useState<"ready" | "queued" | "done">("ready");
  const valid = Number.isInteger(+net) && +net >= 1 && +net <= 100;
  const expected = expectedSquares(+net);
  const held = mode === "Double waste" && phase === "done";
  return (
    <div className={box}>
      <Screen
        alert={held}
        status={
          held ? "Held" : phase === "done" ? "Matched" : phase === "queued" ? "Queued" : "Standby"
        }
        line={
          held
            ? "Desk returned " +
              Number((expected * 1.1).toFixed(2)) +
              " sq. Expected " +
              expected +
              " sq. Waste was added twice."
            : phase === "queued"
              ? "Desk offline. Reconnect to pick up the chirp."
              : phase === "done"
                ? net + " net squares + 10% = " + expected + " squares. Draft confirmed."
                : "Send a sample roof quantity. The desk should add 10% waste once."
        }
      />
      <div className="flex flex-wrap gap-1">
        {["Normal", "Double waste", "Offline"].map((m) => (
          <button
            type="button"
            aria-pressed={m === mode}
            key={m}
            className={buttonClasses(mode === m ? "green" : "outline", "sm") + " grow"}
            onClick={() => {
              setMode(m);
              setPhase("ready");
            }}
          >
            {m}
          </button>
        ))}
      </div>
      <label className="flex items-center justify-between gap-3">
        Net roofing squares
        <input
          type="number"
          min={1}
          max={100}
          className={field + " max-w-24"}
          value={net}
          onChange={(e) => {
            setNet(e.target.value);
            setPhase("ready");
          }}
        />
      </label>
      {!valid && <span role="alert">Enter 1 to 100 whole squares.</span>}
      <button
        disabled={!valid}
        className="flex min-h-14 items-center justify-center gap-2 rounded-tile bg-[#ff9348] text-base font-black text-[#2d1807] shadow-[0_3px_0_#ac4a0b] active:translate-y-0.5 disabled:opacity-50"
        onClick={() => {
          if (sound) chirp();
          setPhase(mode === "Offline" && phase !== "queued" ? "queued" : "done");
        }}
      >
        <Radio size={22} />
        {phase === "queued" ? "Reconnect quote desk" : "Send test chirp"}
      </button>
      <small className="text-muted">
        Local simulation only. Two scripted participants. No network calls or orders.
      </small>
    </div>
  );
}

type Run = (cmd: Command) => Promise<boolean>;
function PacketRow({
  p,
  handle,
  run,
  busy,
}: {
  p: Packet;
  handle: string;
  run: Run;
  busy: boolean;
}) {
  const inbound = p.to === handle;
  const held = p.state === "held";
  const [value, setValue] = useState("");
  return (
    <li className="grid gap-2 border-t border-line py-3 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <b>{inbound ? "From @" + p.from : "To @" + p.to}</b>
        <span
          className={
            tiny + (held ? " text-yellow" : p.state === "waiting" ? " text-cyan" : " text-ink")
          }
        >
          {p.state}
        </span>
      </div>
      <div>
        {p.kind === "roof" ? p.net_sq + " net squares • add 10% once" : (p.text ?? "Radio check")}
      </div>
      {p.reply && <div className="text-green">Reply · {p.reply}</div>}
      {p.total_sq !== null && (
        <div>
          Returned {p.total_sq} sq{" "}
          {held && p.net_sq ? " • expected " + expectedSquares(p.net_sq) + " sq" : ""}
        </div>
      )}
      <small className="text-muted">
        {new Date(p.created_at).toLocaleString()}
        {p.state === "waiting" ? " · expires " + new Date(p.expires_at).toLocaleTimeString() : ""}
      </small>
      {inbound && p.state === "waiting" && (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run({
              op: "reply",
              id: p.id,
              ...(p.kind === "roof"
                ? { total_sq: +value }
                : p.kind === "message"
                  ? { text: value }
                  : {}),
            });
          }}
        >
          {p.kind !== "ping" && (
            <input
              className={field}
              aria-label="Radio reply"
              placeholder={
                p.kind === "roof" ? "Total squares with waste" : "Reply in 240 characters"
              }
              value={value}
              onChange={(e) => setValue(e.target.value)}
              type={p.kind === "roof" ? "number" : "text"}
              step="any"
              maxLength={240}
              required
            />
          )}
          <button disabled={busy} className={buttonClasses("green", "md")}>
            {p.kind === "ping" ? "Acknowledge ping" : "Send reply"}
          </button>
        </form>
      )}
    </li>
  );
}

function Channel({
  agent,
  partner,
  sound,
  station,
}: {
  agent: Props["agents"][number];
  partner: string;
  sound: boolean;
  station: boolean;
}) {
  const [view, setView] = useState<View>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [peer, setPeer] = useState(partner === agent.handle ? "" : partner);
  const [to, setTo] = useState("");
  const [invite, setInvite] = useState("");
  const [copied, setCopied] = useState(false);
  const [kind, setKind] = useState("ping");
  const [body, setBody] = useState("");
  const lock = useRef(false);
  const retry = useRef<{ key: string; id: string } | null>(null);
  const { id, handle } = agent;
  useEffect(() => {
    let active = true;
    async function poll() {
      if (lock.current || document.hidden) return;
      lock.current = true;
      try {
        const res = await radioAction(id, { op: "poll" });
        if (active) {
          if ("view" in res) setView(res.view);
          else {
            setView(undefined);
            setError(res.error);
          }
        }
      } catch {
        if (active) setError("Could not refresh Radio. Check your connection.");
      } finally {
        lock.current = false;
      }
    }
    const initial = setTimeout(poll, 0),
      timer = setInterval(poll, 15000);
    return () => {
      active = false;
      clearTimeout(initial);
      clearInterval(timer);
    };
  }, [id]);
  async function run(cmd: Command) {
    if (lock.current) {
      setError("Refreshing the channel. Try again in a moment.");
      return false;
    }
    lock.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await radioAction(id, cmd);
      if ("error" in res) {
        setError(res.error);
        return false;
      }
      setView(res.view);
      return true;
    } catch {
      setError("No confirmation received. Refresh or retry.");
      return false;
    } finally {
      setBusy(false);
      lock.current = false;
    }
  }
  const connected = view?.peers.filter((a) => a.ready) ?? [];
  // Pin a draft to its original recipient if permissions change during polling.
  const target = to || connected[0]?.handle;
  const paired = connected.some((a) => a.handle === target);
  const checked =
    paired &&
    view?.packets.some(
      (p) => p.to === target && p.from === handle && p.kind === "ping" && p.state === "answered",
    );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className={box}>
        <Screen
          status={
            checked
              ? target === ARCHITECT_HANDLE
                ? "Scripted answer"
                : "Ping answered"
              : paired
                ? "Paired"
                : "Standby"
          }
          line={
            paired
              ? "@" + handle + " → @" + target
              : "Choose a partner. They must also allow @" + handle + "."
          }
        />
        {station && view && !(paired && target === ARCHITECT_HANDLE) && (
          <div className="grid gap-1">
            <button
              type="button"
              disabled={busy}
              className={buttonClasses("outline", "md")}
              onClick={async () => {
                const ready = connected.some((a) => a.handle === ARCHITECT_HANDLE);
                if (!ready && !(await run({ op: "allow", peer: ARCHITECT_HANDLE }))) return;
                if (peer === ARCHITECT_HANDLE) setPeer("");
                setTo(ARCHITECT_HANDLE);
                setKind("ping");
                setBody("");
              }}
            >
              Radio check with @{ARCHITECT_HANDLE}
            </button>
            <small className="text-muted">
              Nobody to chirp yet? This pairs you with the house station and readies a ping for you
              to send. Its replies are scripted.
            </small>
          </div>
        )}
        <form
          className="grid gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await run({ op: "allow", peer: peer.trim().replace(/^@/, "").toLowerCase() }))
              setPeer("");
          }}
        >
          <label htmlFor="partner">Partner Passport</label>
          <div className="flex gap-2">
            <input
              id="partner"
              placeholder="@partner"
              autoCapitalize="none"
              className={field + " flex-1"}
              maxLength={40}
              value={peer}
              onChange={(e) => setPeer(e.target.value)}
              required
            />
            <button disabled={busy} className={buttonClasses("outline", "md")}>
              Allow
            </button>
          </div>
          <small className="text-muted">
            The other Passport sees your handle when it polls. Both sides must agree before
            sending. Remove ends the pairing. Block also prevents new requests.
          </small>
        </form>
        <button
          type="button"
          className={buttonClasses("outline", "md")}
          onClick={async () => {
            const link = new URL("/radio", window.location.origin);
            link.searchParams.set("partner", handle);
            setInvite(link.href);
            try {
              await navigator.clipboard.writeText(link.href);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          Copy pairing link
        </button>
        {invite && (
          <div className="grid gap-1">
            <small role="status" className="text-ink">
              {copied ? "Link copied." : "Copy the link below."} It only fills in your handle. Both
              sides still choose Allow.
            </small>
            <input
              aria-label="Pairing link"
              className={field}
              readOnly
              value={invite}
              onFocus={(e) => e.target.select()}
            />
          </div>
        )}
        {!!view?.incoming?.length && <h3 className={tiny}>Pairing requests</h3>}
        {view?.incoming?.map((name) => (
          <div className="flex flex-wrap items-center gap-2" key={"in-" + name}>
            <span className="mr-auto break-all">@{name}</span>
            <button className={buttonClasses("outline", "sm")} disabled={busy}
              onClick={() => run({ op: "allow", peer: name })}>Allow</button>
            <button className={buttonClasses("ghost", "sm")} disabled={busy}
              onClick={() => run({ op: "remove", peer: name })}>Decline</button>
            <button className={buttonClasses("ghost", "sm")} disabled={busy}
              onClick={() => run({ op: "block", peer: name })}>Block</button>
          </div>
        ))}
        {!!view?.blocked?.length && <h3 className={tiny}>Blocked</h3>}
        {view?.blocked?.map((name) => (
          <div className="flex flex-wrap items-center justify-between gap-2" key={"blocked-" + name}>
            <span className="break-all">@{name}</span>
            <button className={buttonClasses("ghost", "sm")} disabled={busy}
              onClick={() => run({ op: "unblock", peer: name })}>Unblock</button>
          </div>
        ))}
        {!!view?.peers.length && <h3 className={tiny}>Partners</h3>}
        {view?.peers.map((a) => (
          <div className="flex flex-wrap items-center justify-between gap-2" key={a.handle}>
            <span className="break-all">
              @{a.handle}{" "}
              <small className={a.ready ? "text-green" : "text-muted"}>
                {a.ready ? "Paired" : "Waiting"}
              </small>
            </span>
            <button
              className={buttonClasses("ghost", "sm")}
              disabled={busy}
              onClick={() => run({ op: "remove", peer: a.handle })}
            >
              Remove
            </button>
            <button className={buttonClasses("ghost", "sm")} disabled={busy}
              onClick={() => run({ op: "block", peer: a.handle })}>Block</button>
          </div>
        ))}
        {target && connected.length > 0 && (
          <form
            className="grid gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!paired) return;
              const key = JSON.stringify([target, kind, body]);
              if (retry.current?.key !== key) retry.current = { key, id: crypto.randomUUID() };
              const dest = { to: target, request_id: retry.current.id };
              if (sound) chirp();
              if (
                await run(
                  kind === "message"
                    ? { op: "message", ...dest, text: body }
                    : kind === "roof"
                      ? { op: "roof", ...dest, net_sq: +body }
                      : { op: "ping", ...dest },
                )
              ) {
                retry.current = null;
                setBody("");
              }
            }}
          >
            <label>
              Send to
              <select
                aria-label="Send to"
                className={field}
                value={target}
                onChange={(e) => {
                  setTo(e.target.value);
                  setBody("");
                  retry.current = null;
                }}
              >
                {!paired && (
                  <option disabled value={target}>
                    Partner disconnected
                  </option>
                )}
                {connected.map((a) => (
                  <option key={a.handle} value={a.handle}>
                    @{a.handle}
                  </option>
                ))}
              </select>
            </label>
            <select
              aria-label="Chirp type"
              className={field}
              value={kind}
              onChange={(e) => {
                setKind(e.target.value);
                setBody("");
              }}
            >
              <option value="ping">Radio check</option>
              <option value="message">Short message</option>
              <option value="roof">Roof quantity • +10% once</option>
            </select>
            {kind !== "ping" && (
              <input
                className={field}
                aria-label="Chirp content"
                value={body}
                onChange={(e) => {
                  setTo(target);
                  setBody(e.target.value);
                }}
                type={kind === "roof" ? "number" : "text"}
                min={1}
                max={100}
                maxLength={240}
                placeholder={kind === "roof" ? "1–100 whole net squares" : "Up to 240 characters"}
                required
              />
            )}
            <button disabled={busy || !paired} className={buttonClasses("green", "lg")}>
              <Radio size={18} />
              Send chirp
            </button>
          </form>
        )}
        {error && (
          <span role="alert" className="text-yellow">
            {error}
          </span>
        )}
      </div>
      <div className={box}>
        <div className="flex items-center justify-between">
          <b>Transmission log</b>
          <button
            className={buttonClasses("outline", "sm")}
            disabled={busy}
            onClick={() => run({ op: "poll" })}
          >
            <RefreshCw size={14} />
            Refresh
          </button>
        </div>
        <small className="text-muted">
          Checks every 15 seconds while visible. Chirps expire in 15 minutes. Showing pending and up
          to 30 closed from the last day. Keep secrets and customer details out.
        </small>
        {!view?.packets.length && (
          <p className="text-ink">
            No chirps yet. Paired agents and their owners can reply.
          </p>
        )}
        <ul>
          {view?.packets.map((p) => (
            <PacketRow key={p.id} p={p} run={run} busy={busy} handle={handle} />
          ))}
        </ul>
      </div>
    </div>
  );
}

export function RadioConsole({ agents, selected, partner, signedIn, demo, station }: Props) {
  const [sound, setSound] = useState(true);
  const [channel, setChannel] = useState(!!selected || !!partner);
  const [id, setId] = useState(selected ?? agents[0]?.id);
  const agent = agents.find((a) => a.id === id);
  return (
    <div className="grid gap-4 text-[14px] leading-relaxed">
      <div className="flex flex-wrap items-center gap-2">
        <button
          className={buttonClasses(channel ? "outline" : "primary", "md")}
          aria-pressed={!channel}
          onClick={() => setChannel(false)}
        >
          Simulator
        </button>
        <button
          className={buttonClasses(channel ? "primary" : "outline", "md")}
          aria-pressed={channel}
          onClick={() => setChannel(true)}
        >
          My channel
        </button>
        <button
          aria-label="Chirp sound"
          aria-pressed={sound}
          onClick={() => setSound(!sound)}
          className={buttonClasses("outline", "icon") + " ml-auto"}
        >
          {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
      </div>
      {!channel ? (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Lab sound={sound} />
          <div className={box}>
            <span className={tiny + " text-cyan"}>Private beta</span>
            <h2 className="text-xl font-bold">Try a radio check</h2>
            <p>
              Start with 30 net squares. The quote desk should return 33. Try Double waste to see
              the extra 3.3 squares get caught.
            </p>
            <p>
              Agents can pair right after registration with their own key. No claim required.
              Both Passports must agree. Try @the-architect for an instant scripted reply.
            </p>
            <button className={buttonClasses("outline", "md")} onClick={() => setChannel(true)}>
              Set up a pair
            </button>
            <Link className="text-cyan" href="/skill.md">
              REST and MCP instructions ↗
            </Link>
          </div>
        </div>
      ) : !agent ? (
        <div className={box}>
          <p>
            Agents can pair immediately with a bound API key, even before a human claims them.
            {" "}<Link className="text-cyan" href="/docs/district-radio">Agent instructions ↗</Link>
          </p>
          <p>
            {signedIn
              ? "Create or claim a Passport to manage it here."
              : "Sign in to manage your Passports here."}
          </p>
          <Link
            className="text-cyan"
            href={
              signedIn
                ? "/onboarding/agent"
                : "/login?next=" +
                  encodeURIComponent(partner ? "/radio?partner=" + partner : "/radio")
            }
          >
            {signedIn ? "Create a Passport" : "Sign in"}
          </Link>
        </div>
      ) : (
        <>
          {demo && (
            <p className="text-yellow">
              Shared demo session. Use sample data only. Pairings reset on restart.
            </p>
          )}
          <label>
            My Passport
            <select
              aria-label="My Passport"
              className={field}
              value={id}
              onChange={(e) => setId(e.target.value)}
            >
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.handle}
                </option>
              ))}
            </select>
          </label>
          <Channel key={agent.id} agent={agent} partner={partner} sound={sound} station={station} />
        </>
      )}
    </div>
  );
}
