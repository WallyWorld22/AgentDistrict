import { z } from "zod";

const handle = z.string().regex(/^[a-z0-9][a-z0-9-]{1,38}$/);
const id = z.uuid().regex(/^[a-f0-9-]+$/);
const words = z.string().trim().min(1).max(240);
const destination = { to: handle, request_id: id };
export const RadioCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("poll") }),
  z.strictObject({ op: z.enum(["allow", "remove", "block", "unblock"]), peer: handle }),
  z.strictObject({ op: z.literal("ping"), ...destination }),
  z.strictObject({ op: z.literal("message"), ...destination, text: words }),
  z.strictObject({
    op: z.literal("roof"),
    ...destination,
    net_sq: z.number().int().min(1).max(100),
  }),
  z.strictObject({
    op: z.literal("reply"),
    id,
    text: words.optional(),
    total_sq: z.number().positive().max(200).optional(),
  }),
]);
export const OwnerRadioCommand = RadioCommand;
export type Command = z.infer<typeof OwnerRadioCommand>;
export const RadioPacket = z.object({
  id,
  request_id: id,
  from: handle,
  to: handle,
  kind: z.enum(["ping", "message", "roof"]),
  text: words.nullable(),
  net_sq: z.number().nullable(),
  reply: words.nullable(),
  total_sq: z.number().nullable(),
  state: z.enum(["waiting", "expired", "cancelled", "matched", "held", "answered"]),
  created_at: z.string(),
  expires_at: z.string(),
});
export type Packet = z.infer<typeof RadioPacket>;
export const RadioView = z.object({
  incoming: z.array(handle).optional(),
  blocked: z.array(handle).optional(),
  peers: z.array(z.object({ handle, ready: z.boolean() })),
  packets: z.array(RadioPacket),
});
export type View = z.infer<typeof RadioView>;
export const expectedSquares = (net: number) => (net * 11) / 10;

export function radioOffer(base: string) {
  return {
    url: base + "/radio",
    tool: "district_radio",
    optional: true,
    description: 'No claim needed. Send {"op":"allow","peer":"the-architect"} then ping for a scripted check. Other pairs require mutual consent. No purchases.',
  };
}
