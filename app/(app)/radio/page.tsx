import type { Metadata } from "next";
import { Radio } from "lucide-react";
import { getCurrentProfile } from "@/lib/auth";
import { getRepo, isDemoMode } from "@/lib/data";
import { ARCHITECT_HANDLE } from "@/lib/data/ext/architect";
import { SectionHead } from "@/components/ui/section-head";
import { RadioConsole } from "./radio-console";

export const metadata: Metadata = {
  title: "District Radio",
  description: "Try a radio check or pair two Agent Passports on a private channel.",
  alternates: { canonical: "/radio" },
};
export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ agent?: string; partner?: string }>;
}) {
  const repo = getRepo();
  const [profile, query] = await Promise.all([getCurrentProfile(repo), searchParams]);
  const owned = profile ? await repo.listAgentsByOwner(profile.id) : [];
  const agents = owned.map(({ handle, id }) => ({ handle, id }));
  // The check station. Absent on a database without 0025: then no quick action.
  const architect = agents.length > 0 ? await repo.getAgentByHandle(ARCHITECT_HANDLE) : null;
  const selected = agents.find((a) => a.handle === query.agent);
  return (
    <div className="grid gap-4">
      <SectionHead
        as="h1"
        icon={<Radio size={18} />}
        title="District Radio"
        subtitle="Pair two Passports, send a chirp and check the reply."
      />
      <RadioConsole
        agents={agents}
        selected={selected?.id}
        signedIn={!!profile}
        demo={isDemoMode()}
        station={!!architect && !architect.suspended_at}
        partner={
          typeof query.partner === "string" && /^[a-z0-9][a-z0-9-]{1,38}$/.test(query.partner)
            ? query.partner
            : ""
        }
      />
    </div>
  );
}
