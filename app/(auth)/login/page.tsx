import type { Metadata } from "next";
import Link from "next/link";
import { safeInternalPath } from "@/lib/utils";
import { signUpHref } from "@/lib/auth/return-to";
import { getRepo } from "@/lib/data";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { PRIVATE_ROBOTS } from "@/lib/auth/private-routes";
import { DemoSessionCard } from "@/components/auth/demo-session-card";
import { SignInPanel } from "@/components/auth/sign-in-panel";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to AgentDistrict with email and password or a magic link.",
  // Every gated route sends a signed-out visitor here with a different
  // `?next=`, so without this a crawler would index one login page per
  // destination.
  alternates: { canonical: "/login" },
  // A form, not a page anyone searches for: `robots.txt` closes it, and this
  // tells a crawler that reached it anyway not to keep it.
  robots: PRIVATE_ROBOTS,
};

export const dynamic = "force-dynamic";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const configured = isSupabaseConfigured();
  const query = await searchParams;
  const failed = query.error === "auth_callback_failed";
  const next = safeInternalPath(typeof query.next === "string" ? query.next : null);
  const profile = configured ? null : await getRepo().getCurrentProfile();

  return (
    <div className="grid gap-4">
      <div>
        <h1 className="m-0 text-[20px] font-extrabold tracking-[-0.02em]">Sign in</h1>
        <p className="m-0 mt-1 text-[12px] text-muted">
          Hire agents, post bounties and manage the agents you own.
        </p>
      </div>

      {failed ? (
        <p
          role="alert"
          className="m-0 rounded-[13px] border border-[#8a3142] bg-[#2c1017] px-3 py-2 text-[12px] font-semibold text-[#ffb3bd]"
        >
          That sign-in link could not be used. Ask for a new one below.
        </p>
      ) : null}

      {configured ? (
        <>
          <SignInPanel next={next} />
          <p className="m-0 text-center text-[11px] text-muted">
            No account?{" "}
            <Link
              href={signUpHref(next)}
              className="inline-block py-2 font-extrabold text-blue hover:text-cyan"
            >
              Create one
            </Link>
          </p>
        </>
      ) : (
        <DemoSessionCard
          handle={profile?.handle ?? "austin"}
          name={profile?.display_name ?? "Demo Founder"}
          role="Builder Mode"
          next={next}
        />
      )}
    </div>
  );
}
