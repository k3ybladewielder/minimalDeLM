import { describe, expect, test } from "bun:test";
import { createHeadlessApprovalHandler, parseSwarmCliArgs } from "../src/index.ts";
import { BoardStore } from "../src/store.ts";
import { formatTuiHelp, formatTuiIntro, renderDotNav, renderSwarmSnapshot, resolveReleaseVersion } from "../src/tui.ts";

describe("Fase C: Algebrica TUI & Headless / JSON Mode", () => {
  test("parseSwarmCliArgs parses --headless, --json, --tui, and --auto-approve-hitl", () => {
    const parsed = parseSwarmCliArgs(["--headless", "--json", "--auto-approve-hitl", "Research"]);
    expect(parsed.flags.headless).toBe(true);
    expect(parsed.flags.json).toBe(true);
    expect(parsed.flags.tui).toBe(false);
    expect(parsed.flags.autoApproveHitl).toBe(true);
  });

  test("createHeadlessApprovalHandler fails closed by default", async () => {
    const denyHandler = createHeadlessApprovalHandler(false);
    const res = await denyHandler({ workerId: "w-1", taskId: "t-1", toolName: "slack.post", args: {} });
    expect(res.approved).toBe(false);
    expect(res.reason).toContain("fail-closed");

    const allowHandler = createHeadlessApprovalHandler(true);
    const res2 = await allowHandler({ workerId: "w-1", taskId: "t-1", toolName: "slack.post", args: {} });
    expect(res2.approved).toBe(true);
  });

  test("Algebrica TUI renders dot navigation and live DeLM swarm snapshot", () => {
    const nav = renderDotNav(1);
    expect(nav).toContain("Setup");
    expect(nav).toContain("● Swarm");
    expect(nav).toContain("Verified Gists");

    const store = new BoardStore(":memory:");
    const root = store.createRootTask("Compare vector DBs");
    store.claimTask("w-1", 10_000);
    const ev = store.recordEvidence(root.id, "w-1", "fetch", {}, "data");
    store.insertGist({
      taskId: root.id,
      workerId: "w-1",
      summary: "Verified summary.",
      evidenceIds: [ev.id],
      markDone: true,
    });

    const snap = renderSwarmSnapshot({
      store,
      openRouterRemainingUsd: 4.5,
      config: {
        dbPath: ":memory:",
        workers: 3,
        leaseMs: 10_000,
        taskTimeoutMs: 10_000,
        stallMs: 10_000,
        loopThreshold: 3,
        maxTotalTokens: 10_000,
        verifySemantic: false,
        sandbox: { runtime: "docker", workspaceDir: "/tmp" },
        backend: { type: "embedded", provider: "openrouter", model: "openai/gpt-4o-mini" },
      },
    });
    expect(snap).toContain("minimalDeLM");
    expect(snap).toContain("sandbox:docker");
    expect(snap).toContain("OR rem: $4.5000");
    expect(snap).toContain("Global Task Queue (1/1 done)");
    expect(snap).toContain("Verified summary.");
    store.close();
  });

  test("formatTuiHelp lists /help, CLI flags, and sandbox options", () => {
    const help = formatTuiHelp();
    expect(help).toContain("/help");
    expect(help).toContain("--tui");
    expect(help).toContain("--headless --json");
    expect(help).toContain("export-replay");
    expect(help).toContain("--sandbox docker|podman|bwrap|none");
    expect(help).toContain("--max-cost-usd");
  });

  test("formatTuiIntro presents minimalDeLM card and introduces configuration steps", () => {
    const intro = formatTuiIntro("/home/user/minimalDeLM");
    const release = resolveReleaseVersion();
    expect(release).toMatch(/^\d+\.\d+\.\d+/);
    expect(intro).toContain("minimalDeLM");
    expect(intro).toContain(release);
    expect(intro).toContain("Overview");
    expect(intro).toContain("SQLite Knowledge Board");
    expect(intro).toContain("Next: configure backend, model, sandbox & goal.");
    expect(intro).toContain("Start configuration");
    expect(intro).toContain("[Task Queue]");
    expect(intro).toContain("[w1]");
    expect(intro).toContain("Admit");
    expect(intro).toContain("[Board · ✓]");
  });
});
