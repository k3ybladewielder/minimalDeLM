import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { AdmissionGate } from "./admission.ts";
import { CliBackend } from "./backends/cli.ts";
import { EmbeddedBackend } from "./backends/embedded.ts";
import { McpGateway, startBoardMcpServer, type ApprovalHandler, type BoardMcpServerHandle } from "./mcp.ts";
import { exportReplayFromDb, redactSecrets } from "./replay.ts";
import { SANDBOX_RUNTIMES, SandboxRunner, type SandboxRuntime } from "./sandbox.ts";
import { BoardStore } from "./store.ts";
import { createTuiApprovalHandler, runInteractiveSetupTui } from "./tui.ts";
import type { SwarmConfig, WorkerBackend } from "./types.ts";
import { startLeaseSweeper } from "./watchdog.ts";
import { runWorkerLoop } from "./worker.ts";

export interface RunSwarmOptions {
  approvalHandler?: ApprovalHandler;
}

export async function runSwarm(goal: string, config: SwarmConfig, options?: RunSwarmOptions) {
  const store = new BoardStore(config.dbPath);
  const mcp = config.mcpConfigPath
    ? McpGateway.fromFile(config.mcpConfigPath, options?.approvalHandler)
    : McpGateway.empty(options?.approvalHandler);
  let boardServer: BoardMcpServerHandle | undefined;
  let stopSweeper: (() => void) | undefined;
  let sandbox: SandboxRunner | undefined;

  try {
    await mcp.connectAll();
    if (config.sandbox && config.sandbox.runtime !== "none") {
      const wsRoot = resolve(config.sandbox.workspaceDir);
      const isInsideWs = (p: string) => {
        const rp = resolve(p);
        return rp === wsRoot || rp.startsWith(`${wsRoot}/`);
      };
      if (config.dbPath !== ":memory:" && isInsideWs(config.dbPath)) {
        throw new Error(`Sandbox workspaceDir (${wsRoot}) must not contain dbPath (${config.dbPath}).`);
      }
      if (config.mcpConfigPath && isInsideWs(config.mcpConfigPath)) {
        throw new Error(`Sandbox workspaceDir (${wsRoot}) must not contain mcpConfigPath (${config.mcpConfigPath}).`);
      }
      sandbox = new SandboxRunner(config.sandbox);
      await sandbox.start();
      mcp.attachSandbox(sandbox);
    }

    const admission = new AdmissionGate(store, {
      verifySemantic: config.verifySemantic,
      semanticProvider: config.backend.provider,
      semanticModel: config.backend.model,
      requireExternalEvidence: mcp.listAllowedTools().length > 0,
    });

    let backend: WorkerBackend;
    if (config.backend.type === "cli") {
      boardServer = await startBoardMcpServer(store, admission, mcp);
      backend = new CliBackend(
        config.backend,
        {
          url: boardServer.url,
          token: boardServer.token,
          issueToken: boardServer.issueToken,
          revokeToken: boardServer.revokeToken,
        },
        store,
      );
    } else {
      backend = new EmbeddedBackend(store, admission, mcp, config.backend);
    }

    const root = store.createRootTask(goal);
    stopSweeper = startLeaseSweeper(store, 5_000);
    const workerCount = Math.min(32, Math.max(1, config.workers));

    const workers = Array.from({ length: workerCount }, (_, i) =>
      runWorkerLoop({
        workerId: `w-${i + 1}`,
        store,
        backend,
        config,
      }),
    );
    await Promise.all(workers);

    return {
      rootTaskId: root.id,
      tasks: store.getAllTasks(),
      gists: store.getAllVerifiedGists(),
      errors: store.getFailureEvidence(),
      totalTokens: store.getTotalTokensUsed(),
      totalCostUsd: store.getTotalCostUsd(),
    };
  } finally {
    if (stopSweeper) stopSweeper();
    if (boardServer) await boardServer.close();
    if (sandbox) await sandbox.stop();
    await mcp.closeAll();
    store.close();
  }
}

export function parseSwarmCliArgs(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      nagents: { type: "string", default: "3" },
      backend: { type: "string", default: "embedded" },
      provider: { type: "string", default: "openai" },
      model: { type: "string", default: "gpt-4o-mini" },
      cli: { type: "string", default: "pi" },
      mcp: { type: "string" },
      db: { type: "string", default: "minimaldelm.db" },
      "max-cost-usd": { type: "string" },
      sandbox: { type: "string", default: "none" },
      "sandbox-image": { type: "string", default: "alpine:3.20" },
      "sandbox-workspace": { type: "string" },
      "verify-semantic": { type: "boolean", default: false },
      headless: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      tui: { type: "boolean", default: false },
      "auto-approve-hitl": { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const nagents = Math.min(32, Math.max(1, Number.parseInt(values.nagents ?? "3", 10) || 3));
  let maxCostUsd: number | undefined;
  if (values["max-cost-usd"] !== undefined) {
    const raw = values["max-cost-usd"].trim();
    if (!/^\d+(\.\d+)?$/.test(raw)) {
      throw new Error(`Invalid --max-cost-usd value "${values["max-cost-usd"]}". Must be a positive number.`);
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      throw new Error(`Invalid --max-cost-usd value "${values["max-cost-usd"]}". Must be > 0.`);
    }
    maxCostUsd = parsed;
  }
  const rawSandbox = values.sandbox ?? "none";
  if (rawSandbox !== "none" && !(SANDBOX_RUNTIMES as readonly string[]).includes(rawSandbox)) {
    throw new Error(`Invalid --sandbox value "${rawSandbox}". Choose one of: ${SANDBOX_RUNTIMES.join(", ")}, or none.`);
  }
  const sandboxRuntime = rawSandbox as SandboxRuntime;
  const defaultMcpPath = join(process.cwd(), "mcp.config.json");
  const mcpConfigPath = values.mcp ?? (existsSync(defaultMcpPath) ? defaultMcpPath : undefined);
  return {
    goal: positionals.join(" ").trim(),
    flags: {
      headless: Boolean(values.headless),
      json: Boolean(values.json),
      tui: Boolean(values.tui),
      autoApproveHitl: Boolean(values["auto-approve-hitl"]),
    },
    config: {
      dbPath: values.db!,
      workers: nagents,
      leaseMs: 60_000,
      taskTimeoutMs: 180_000,
      stallMs: 45_000,
      loopThreshold: 3,
      maxTotalTokens: 200_000,
      maxCostUsd,
      verifySemantic: Boolean(values["verify-semantic"]),
      mcpConfigPath,
      sandbox: {
        runtime: sandboxRuntime,
        workspaceDir: values["sandbox-workspace"] ?? join(process.cwd(), "workspace"),
        image: values["sandbox-image"],
      },
      backend: {
        type: values.backend === "cli" ? "cli" : "embedded",
        provider: values.provider,
        model: values.model,
        cliTool: (values.cli as "pi" | "claude" | "codex") ?? "pi",
      },
    } satisfies SwarmConfig,
  };
}

export function createHeadlessApprovalHandler(autoApprove = false): ApprovalHandler {
  return async () =>
    autoApprove
      ? { approved: true }
      : { approved: false, reason: "Rejected automatically: non-interactive headless mode (fail-closed)." };
}

if (import.meta.main) {
  const rawArgs = Bun.argv.slice(2);
  if (rawArgs[0] === "export-replay") {
    const dbPath = rawArgs[1] ?? "minimaldelm.db";
    const outPath = rawArgs[2] ?? "replay.json";
    const fixture = exportReplayFromDb(dbPath, outPath);
    console.log(`Exported replay (${fixture.tasks.length} tasks, ${fixture.failureEvidence.length} failures) -> ${outPath}`);
    process.exit(0);
  }

  const parsed = parseSwarmCliArgs(rawArgs);
  let goal = parsed.goal;
  let config: SwarmConfig = parsed.config;
  const flags = parsed.flags;
  const useTui = flags.tui || (!goal && !flags.headless && !flags.json && Boolean(process.stdin.isTTY));

  if (useTui) {
    const setup = await runInteractiveSetupTui(config);
    goal = setup.goal;
    config = setup.config;
  }

  if (!goal) {
    console.error(
      'Usage: bun run src/index.ts "<goal>" [--nagents 3] [--backend embedded|cli] [--provider openai|openrouter|ollama|llamacpp] [--model gpt-4o-mini] [--sandbox docker|podman|bwrap|none] [--max-cost-usd 0.50] [--mcp mcp.config.json] [--headless] [--json] [--tui]',
    );
    process.exit(1);
  }

  const approvalHandler: ApprovalHandler | undefined =
    flags.headless || !process.stdin.isTTY
      ? createHeadlessApprovalHandler(flags.autoApproveHitl)
      : useTui
        ? createTuiApprovalHandler()
        : undefined;

  if (flags.json) {
    console.log(JSON.stringify({ event: "swarm_started", goal, workers: config.workers, sandbox: config.sandbox?.runtime ?? "none" }));
  }

  let result: Awaited<ReturnType<typeof runSwarm>>;
  try {
    result = await runSwarm(goal, config, { approvalHandler });
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    if (flags.json) {
      console.log(JSON.stringify({ event: "swarm_error", error: msg }));
    } else {
      console.error(`\n[minimalDeLM] Error: ${msg}`);
    }
    process.exit(1);
  }
  const unfinished = result.tasks.filter((t) => t.status !== "done");

  if (flags.json) {
    console.log(
      JSON.stringify({
        event: "swarm_done",
        rootTaskId: result.rootTaskId,
        done: result.tasks.length - unfinished.length,
        totalTasks: result.tasks.length,
        totalTokens: result.totalTokens,
        totalCostUsd: result.totalCostUsd,
        gists: result.gists,
        unfinished,
        errors: result.errors,
      }),
    );
    if (unfinished.length > 0) process.exit(1);
  } else {
    console.log("\n=== Verified Gists ===");
    if (result.gists.length === 0) {
      console.log("(none)");
    } else {
      for (const g of result.gists) {
        console.log(`[seq=${g.seq}] (${g.task_id}) ${g.summary} [evidence: ${g.evidence_ids.join(", ")}]`);
      }
    }

    console.log(
      `\n=== Swarm Status (${result.tasks.length - unfinished.length}/${result.tasks.length} done | tokens=${result.totalTokens} | cost=$${result.totalCostUsd.toFixed(4)}) ===`,
    );
    if (unfinished.length > 0) {
      for (const t of unfinished) {
        console.error(`- [${t.status}] (${t.id}) ${t.goal} (attempts=${t.attempts}/${t.max_attempts})`);
      }
      for (const ev of result.errors) {
        console.error(`  [${ev.tool_name}] (${ev.task_id}): ${redactSecrets(ev.content.slice(0, 300))}`);
      }
      process.exit(1);
    }
  }
}
