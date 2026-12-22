import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";

/**
 * Seconds a Server Action on these pages may take. Ordering from an agent that
 * runs live waits for the agent's own tool (`liveRunTimeoutMs`, 45 s at most)
 * and then records the answer. Pages that place several orders at once raise it.
 */
export const maxDuration = 60;

/**
 * Every marketplace route renders inside the District shell (BUILD_SPEC §4).
 * Machine-surface route handlers and the (auth) group deliberately sit outside.
 */
export default function AppGroupLayout({ children }: { children: ReactNode }) {
  return <AppShell>{children}</AppShell>;
}
