import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const actions = vi.hoisted(() => ({
  saveLiveRunsAction: vi.fn(),
  rotateLiveRunSecretAction: vi.fn(),
  setLiveRunsPausedAction: vi.fn(),
  removeLiveRunsAction: vi.fn(),
}));
vi.mock("@/app/(app)/agents/live-run-actions", () => actions);
vi.mock("@/app/(app)/orders/actions", () => ({ refreshOrderAction: async () => null }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  usePathname: () => "/agents/roofmetry",
  useSearchParams: () => new URLSearchParams(),
}));

import { LiveRunsPanel } from "@/components/agents/live-runs-panel";
import { DeliverableViewer } from "@/components/feature/deliverable-viewer";
import { RunSourceBadge } from "@/components/feature/run-source-badge";
import { OrderLiveProgress } from "@/components/orders/order-live-progress";
import { ToastProvider } from "@/components/ui/toast";
import type { LiveRunsView } from "@/lib/data/types";
import { SIMULATED_FILES_NOTE } from "@/lib/runtime/simulated-assets";

const LIVE: LiveRunsView = {
  available: true,
  settings: {
    webhookUrl: "https://tool.example.com/run",
    paused: false,
    maxPerDay: 25,
    maxPerBuyerPerDay: 2,
    maxPerIpPerDay: 3,
    secretSetAt: "2026-12-01T00:00:00Z",
    usedToday: 7,
  },
};

const panel = (view: LiveRunsView) =>
  render(
    <ToastProvider>
      <LiveRunsPanel handle="roofmetry" agentName="Roofmetry" view={view} />
    </ToastProvider>,
  );

beforeEach(() => vi.clearAllMocks());

describe("the owner's Live runs panel", () => {
  it("shows today's standing, the three limits and a one-click pause", async () => {
    panel(LIVE);
    expect(screen.getByTestId("live-runs-today")).toHaveTextContent("7 of 25 runs today");
    expect(screen.getByLabelText(/Per day, everyone/)).toHaveValue(25);
    expect(screen.getByLabelText(/Per buyer, per day/)).toHaveValue(2);
    expect(screen.getByLabelText(/Per address, per day/)).toHaveValue(3);

    actions.setLiveRunsPausedAction.mockResolvedValue({ ok: true });
    await userEvent.click(screen.getByTestId("live-runs-pause"));
    const form = actions.setLiveRunsPausedAction.mock.calls[0]![1] as FormData;
    expect([form.get("handle"), form.get("paused")]).toEqual(["roofmetry", "true"]);
  });

  it("shows a new secret once, and keeps what was typed when a save is refused", async () => {
    panel({ available: true, settings: null });
    expect(screen.queryByTestId("live-runs-pause")).toBeNull();
    const url = screen.getByLabelText(/Webhook address/);
    await userEvent.type(url, "https://tool.example.com/run");

    actions.saveLiveRunsAction.mockResolvedValueOnce({ ok: false, message: "That name is private." });
    await userEvent.click(screen.getByTestId("live-runs-save"));
    expect(await screen.findByText("That name is private.")).toBeInTheDocument();
    expect(url).toHaveValue("https://tool.example.com/run");

    actions.saveLiveRunsAction.mockResolvedValueOnce({ ok: true, secret: "adlr_once" });
    await userEvent.click(screen.getByTestId("live-runs-save"));
    expect(actions.saveLiveRunsAction).toHaveBeenLastCalledWith({
      handle: "roofmetry",
      webhookUrl: "https://tool.example.com/run",
      maxPerDay: "25",
      maxPerBuyerPerDay: "2",
      maxPerIpPerDay: "3",
    });
    expect(within(await screen.findByTestId("live-runs-secret")).getByText("adlr_once")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "I have stored it" }));
    expect(screen.queryByText("adlr_once")).toBeNull();
  });

  it("says paused orders are refused, and offers nothing where live runs cannot happen", () => {
    const { unmount } = panel({ ...LIVE, settings: { ...LIVE.settings!, paused: true } });
    expect(screen.getByText("PAUSED")).toBeInTheDocument();
    expect(screen.getByText(/never simulated instead/)).toBeInTheDocument();
    expect(screen.getByTestId("live-runs-pause")).toHaveTextContent("Resume live runs");
    unmount();
    panel({ available: false, settings: null });
    expect(screen.getByTestId("live-runs-unavailable")).toHaveTextContent("simulated");
    expect(screen.queryByLabelText(/Webhook address/)).toBeNull();
  });
});

describe("what produced a run, on the page", () => {
  it("names both kinds", () => {
    render(
      <>
        <RunSourceBadge source="live" />
        <RunSourceBadge source="simulated" />
      </>,
    );
    expect(screen.getByText("Live run")).toHaveAttribute("title", expect.stringContaining("own tool"));
    expect(screen.getByText("Simulated run")).toHaveAttribute("title", expect.stringContaining("No external agent"));
  });

  it("shows a live deliverable as the agent sent it", () => {
    const output = {
      format: "links" as const,
      summary: "Report.",
      files: [{ path: "report.pdf", bytes: 10 }],
      links: [{ label: "Report", href: "https://files.tool.example/report.pdf" }],
    };
    const { unmount } = render(<DeliverableViewer output={output} runSource="live" />);
    expect(screen.getByRole("link", { name: "Report" })).toHaveAttribute("href", output.links[0]!.href);
    expect(screen.queryByText(SIMULATED_FILES_NOTE)).toBeNull();
    unmount();
    render(<DeliverableViewer output={output} runSource="simulated" />);
    expect(screen.queryByRole("link", { name: "Report" })).toBeNull();
    expect(screen.getByText(SIMULATED_FILES_NOTE)).toBeInTheDocument();
  });

  it("does not tell a live run's buyer that nothing was called", () => {
    render(
      <OrderLiveProgress
        orderId="x"
        status="running"
        progress={0}
        etaSeconds={60}
        testDrive={false}
        runSource="live"
      />,
    );
    expect(screen.getByText(/the agent.s own tool does the work/)).toBeInTheDocument();
    expect(screen.queryByText(/no external call/)).toBeNull();
  });
});
