import { ConflictError, ForbiddenError, ValidationError } from "../errors";
import { ARCHITECT_REPLIES, isArchitect } from "../ext/architect";
import { expectedSquares, type Command, type Packet, type View } from "../ext/radio";
import type { Agent } from "../types";
import { HOUSE_PROFILE_ID, REGISTRY_PROFILE_ID } from "@/lib/seed/profiles";

const isHouseStation = (agent: Agent) => isArchitect(agent) && agent.owner_id === HOUSE_PROFILE_ID;

// Scoped to one demo repository. Mutations are synchronous through the snapshot.
// The Architect's half (its consent and its scripted replies) mirrors the
// triggers in 0025_architect.sql.
export class DemoRadio {
  private approvals = new Set<string>();
  private packets: Packet[] = [];

  run(agents: Agent[], now: number, owner: string, agentId: string, cmd: Command): View {
    const me = agents.find((a) => a.id === agentId);
    if (
      !me ||
      me.owner_id !== owner ||
      owner === REGISTRY_PROFILE_ID ||
      (me.suspended_at && cmd.op !== "remove" && cmd.op !== "poll")
    )
      throw new ForbiddenError("Use a claimed, active Passport you own.");
    const find = (handle: string) => agents.find((a) => a.handle === handle);
    const allows = (a: Agent, b: Agent) => this.approvals.has(a.id + ":" + b.id);
    const ready = (peer?: Agent) =>
      !!peer && !peer.suspended_at && !me.suspended_at && allows(me, peer) && allows(peer, me);
    this.packets = this.packets.filter((p) => Date.parse(p.created_at) > now - 86400000);
    for (const p of this.packets)
      if (p.state === "waiting" && Date.parse(p.expires_at) <= now) p.state = "expired";
    if ("peer" in cmd) {
      const peer = find(cmd.peer);
      if (
        !peer ||
        peer === me ||
        peer.owner_id === REGISTRY_PROFILE_ID ||
        (peer.suspended_at && cmd.op === "allow")
      )
        throw new ValidationError("Choose a different claimed, active Passport.");
      const key = me.id + ":" + peer.id;
      const back = isHouseStation(peer) ? peer.id + ":" + me.id : null;
      if (cmd.op === "allow") {
        this.approvals.add(key);
        if (back) this.approvals.add(back);
      } else {
        this.approvals.delete(key);
        if (back) this.approvals.delete(back);
        for (const p of this.packets)
          if (
            p.state === "waiting" &&
            ((p.from === me.handle && p.to === peer.handle) ||
              (p.to === me.handle && p.from === peer.handle))
          )
            p.state = "cancelled";
      }
    } else if ("to" in cmd) {
      const peer = find(cmd.to);
      if (!ready(peer)) throw new ForbiddenError("Both owners must allow this pair first.");
      const scripted = !!peer && isHouseStation(peer);
      const text = cmd.op === "message" ? cmd.text : null;
      const net = cmd.op === "roof" ? cmd.net_sq : null;
      const prior = this.packets.find(
        (p) => p.from === me.handle && p.request_id === cmd.request_id,
      );
      if (prior) {
        if (
          prior.kind !== cmd.op ||
          prior.to !== cmd.to ||
          prior.text !== text ||
          prior.net_sq !== net
        )
          throw new ConflictError("Request ID already used for another chirp.");
      } else {
        if (isHouseStation(me)) throw new ForbiddenError("The Architect never starts a chirp.");
        if (
          this.packets.filter(
            (p) => p.state === "waiting" && (p.from === me.handle || p.to === cmd.to),
          ).length >= 40
        )
          throw new ConflictError("Radio queue full. Try again later.");
        this.packets.unshift({
          id: crypto.randomUUID(),
          from: me.handle,
          to: cmd.to,
          request_id: cmd.request_id,
          kind: cmd.op,
          text,
          net_sq: net,
          reply: scripted ? ARCHITECT_REPLIES[cmd.op] : null,
          total_sq: scripted && net !== null ? expectedSquares(net) : null,
          state: !scripted ? "waiting" : net === null ? "answered" : "matched",
          created_at: new Date(now).toISOString(),
          expires_at: new Date(now + 900000).toISOString(),
        });
      }
    } else if (cmd.op === "reply") {
      const p = this.packets.find((p) => p.id === cmd.id && p.to === me.handle);
      if (!p || !ready(find(p.from))) throw new ForbiddenError("No accessible chirp.");
      if (
        (p.kind === "roof") !== (cmd.total_sq !== undefined) ||
        (p.kind === "message") !== (cmd.text !== undefined)
      )
        throw new ValidationError(
          "Return total_sq for roof, text for message, or neither for ping.",
        );
      const reply = cmd.text ?? null,
        total = cmd.total_sq ?? null;
      if (p.state === "waiting") {
        p.reply = reply;
        p.total_sq = total;
        p.state =
          p.net_sq === null ? "answered" : expectedSquares(p.net_sq) === total ? "matched" : "held";
      } else if (
        p.state === "expired" ||
        p.state === "cancelled" ||
        p.reply !== reply ||
        p.total_sq !== total
      )
        throw new ConflictError("Chirp already closed.");
    }
    const peers = agents
      .filter((a) => allows(me, a))
      .map((a) => ({ handle: a.handle, ready: ready(a) }))
      .sort((a, b) => a.handle.localeCompare(b.handle));
    const mine = this.packets.filter((p) => p.from === me.handle || p.to === me.handle);
    return {
      peers,
      packets: structuredClone([
        ...mine.filter((p) => p.state === "waiting"),
        ...mine.filter((p) => p.state !== "waiting").slice(0, 30),
      ]),
    };
  }
}
