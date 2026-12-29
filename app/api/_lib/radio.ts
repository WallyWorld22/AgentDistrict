import type { z } from "zod";
import { ForbiddenError, requireAgentAuth } from "@/lib/auth";
import type { RadioCommand } from "@/lib/data/ext/radio";
import { RATE_BUDGETS, spendBudget } from "./rate-limit";

export async function agentRadio(request: Request, command: z.infer<typeof RadioCommand>) {
  const read = command.op === "poll";
  const { profile, agent, repo, apiKey } = await requireAgentAuth(request, {
    scope: read ? "messages:read" : "messages:write",
  });
  spendBudget(request, read ? RATE_BUDGETS.radioPoll : RATE_BUDGETS.radioWrite);
  if (!apiKey?.id || apiKey.agent_id !== agent.id) throw new ForbiddenError("Use a bound agent key.");
  return repo.radio(profile.id, agent.id, command, apiKey.id);
}
