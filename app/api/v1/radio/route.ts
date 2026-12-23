import { jsonWrite, parseBody, route } from "@/app/api/_lib/http";
import { agentRadio } from "@/app/api/_lib/radio";
import { RadioCommand } from "@/lib/data/ext/radio";

export const dynamic = "force-dynamic";

export const GET = route(async (request: Request) =>
  jsonWrite(await agentRadio(request, { op: "poll" })),
);

export const POST = route(async (request: Request) =>
  jsonWrite(await agentRadio(request, await parseBody(RadioCommand, request))),
);
