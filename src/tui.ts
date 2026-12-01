import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Container,
  Input,
  ProcessTerminal,
  SelectList,
  Spacer,
  Text,
  TuiMainScreen,
  type SelectItem,
  type SelectListTheme,
} from "@earendil-works/pi-tui";
import type { ApprovalDecision, ApprovalRequest } from "./mcp.ts";
import { fetchOpenRouterKeyStatus, LOCAL_MODEL_PRESETS } from "./providers.ts";
import { SANDBOX_RUNTIMES, type SandboxRuntime } from "./sandbox.ts";
import type { BoardStore } from "./store.ts";
import type { SwarmConfig } from "./types.ts";

// Algebrica-inspired sober editorial ANSI helpers
const ANSI_RESET = "\x1b[0m";
const ACCENT = "\x1b[38;2;37;99;235m"; // #2563eb
const MUTED = "\x1b[38;2;100;100;107m"; // #64646b
const RULE_COLOR = "\x1b[38;2;200;200;195m";
const BOLD = "\x1b[1m";

export const algebrica = {
  bold: (s: string) => `${BOLD}${s}${ANSI_RESET}`,
  accent: (s: string) => `${ACCENT}${s}${ANSI_RESET}`,
  muted: (s: string) => `${MUTED}${s}${ANSI_RESET}`,
  rule: (width = 72) => `${RULE_COLOR}${"─".repeat(Math.min(72, Math.max(20, width)))}${ANSI_RESET}`,
};

export function renderDotNav(activeStep: 0 | 1 | 2): string {
  const labels = ["Setup", "Swarm", "Verified Gists"];
  return labels
    .map((label, idx) =>
      idx === activeStep ? algebrica.accent(`● ${label}`) : algebrica.muted(`○ ${label}`),
    )
    .join(algebrica.muted("  •  "));
}

export function formatHeaderLine(meta: string[], activeStep: 0 | 1 | 2): string {
  const title = `${algebrica.bold("minimalDeLM")}   ${renderDotNav(activeStep)}`;
  const sub = meta.length > 0 ? `\n${algebrica.muted(meta.join(" • "))}` : "";
  return `${title}${sub}\n${algebrica.rule()}`;
}

export function renderSwarmSnapshot(params: {
  store: BoardStore;
  config: SwarmConfig;
  openRouterRemainingUsd?: number | null;
  pendingHitl?: ApprovalRequest | null;
}): string {
  const { store, config, openRouterRemainingUsd, pendingHitl } = params;
  const tasks = store.getAllTasks();
  const gists = store.getAllVerifiedGists();
  const doneCount = tasks.filter((t) => t.status === "done").length;
  const activeWorkers = tasks.filter((t) => t.status === "claimed");

  const meta = [
    config.backend.type,
    config.backend.type === "cli"
      ? (config.backend.cliTool ?? "pi")
      : `${config.backend.provider ?? "openai"}/${config.backend.model ?? "gpt-4o-mini"}`,
    `sandbox:${config.sandbox?.runtime ?? "none"}`,
    `${config.workers} agents`,
    `$${store.getTotalCostUsd().toFixed(4)}`,
  ];
  if (openRouterRemainingUsd !== undefined && openRouterRemainingUsd !== null) {
    meta.push(`OR rem: $${openRouterRemainingUsd.toFixed(4)}`);
  }

  const lines: string[] = [
    formatHeaderLine(meta, doneCount === tasks.length && tasks.length > 0 ? 2 : 1),
    "",
    algebrica.bold(`Global Task Queue (${doneCount}/${tasks.length} done)`),
  ];

  for (const t of tasks.slice(0, 12)) {
    const tag =
      t.status === "done"
        ? algebrica.accent("✓")
        : t.status === "claimed"
          ? algebrica.accent("●")
          : algebrica.muted("○");
    const owner = t.claimed_by ? algebrica.muted(` [${t.claimed_by}]`) : "";
    lines.push(`  ${tag} ${t.id} ${t.goal.slice(0, 56)}${owner}`);
  }

  lines.push("", algebrica.bold(`Active Peer Workers (${activeWorkers.length}/${config.workers})`));
  if (activeWorkers.length === 0) {
    lines.push(algebrica.muted("  waiting for tasks or converging..."));
  } else {
    for (const w of activeWorkers) {
      lines.push(`  ${algebrica.accent("›")} ${w.claimed_by} -> ${w.id}`);
    }
  }

  lines.push("", algebrica.bold(`Shared Verified Context (${gists.length} gists)`));
  for (const g of gists.slice(-6)) {
    lines.push(`  ${algebrica.muted(`[seq=${g.seq}]`)} ${g.summary.slice(0, 68)}`);
  }

  if (pendingHitl) {
    lines.push(
      "",
      algebrica.rule(),
      algebrica.accent(`[HITL] Approval required — ${pendingHitl.workerId} (${pendingHitl.taskId})`),
      `  Tool: ${pendingHitl.toolName}`,
      `  Args: ${JSON.stringify(pendingHitl.args).slice(0, 120)}`,
      algebrica.bold("  Press [y] to approve or [n] to reject"),
    );
  }

  return lines.join("\n");
}

const selectTheme: SelectListTheme = {
  selectedPrefix: (t) => algebrica.accent(t),
  selectedText: (t) => algebrica.bold(t),
  description: (t) => algebrica.muted(t),
  scrollInfo: (t) => algebrica.muted(t),
  noMatch: (t) => algebrica.muted(t),
};

async function promptSelect(
  tui: TuiMainScreen,
  title: string,
  meta: string[],
  items: SelectItem[],
  cancelValue = items[0]!.value,
): Promise<string> {
  return new Promise((resolve) => {
    const root = new Container();
    root.addChild(new Text(formatHeaderLine(meta, 0), 2, 1));
    root.addChild(new Text(algebrica.bold(title), 2, 0));
    root.addChild(new Spacer(1));
    const list = new SelectList(items, Math.min(8, items.length), selectTheme);
    list.onSelect = (item) => resolve(item.value);
    list.onCancel = () => resolve(cancelValue);
    root.addChild(list);
    tui.clear();
    tui.addChild(root);
    tui.setFocus(list);
    tui.requestRender();
  });
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}

function padVisible(s: string, width: number): string {
  const len = stripAnsi(s).length;
  return len >= width ? s : s + " ".repeat(width - len);
}

export function resolveReleaseVersion(): string {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const git = spawnSync("git", ["describe", "--tags", "--abbrev=0"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (git.status === 0 && git.stdout.trim()) {
    return git.stdout.trim().replace(/^v/, "");
  }
  try {
    const pkg = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8")) as { version?: string };
    if (pkg.version) return pkg.version;
  } catch {
    // ignore
  }
  return "0.0.0";
}

export function formatTuiIntro(cwd = process.cwd()): string {
  const INNER = 74;
  const LEFT_W = 18;
  const RIGHT_W = 49;
  const border = (s: string) => `${RULE_COLOR}${s}${ANSI_RESET}`;
  const version = resolveReleaseVersion();

  const emblem = [
    "",
    "  [Task Queue]◄──┐",
    "  ┌────┬─────┐   │",
    "  ▼    ▼     ▼   │",
    "[w1]  [w2]  [w3] │",
    "  │    │     │   │",
    "  ▼    ▼     ▼   │",
    " ┌───────────┐   │",
    " │   Admit   │   │",
    " │ (CAS+Ev)  │   │",
    " └─────┬─────┘   │",
    "       ▼         │",
    "  [Board · ✓]────┘",
  ];

  const actionRow = (label: string, key: string) => {
    const gap = Math.max(1, RIGHT_W - label.length - key.length);
    return `${label}${" ".repeat(gap)}${algebrica.muted(key)}`;
  };

  const right = [
    `${algebrica.bold("minimalDeLM")}  ${algebrica.muted(version)}`,
    "",
    algebrica.muted("Overview"),
    "",
    `• Role-free agents on a SQLite Knowledge Board`,
    `• Evidence-gated Admission (evidence_ids + CAS)`,
    `• Default-deny MCP, sandbox & cost watchdog`,
    "",
    algebrica.muted("Next: configure backend, model, sandbox & goal."),
    "",
    actionRow("Start configuration", "Enter"),
    actionRow("Commands & flags", "/help"),
    actionRow("Quit", "Esc"),
  ];

  const shortCwd = cwd.replace(process.env.HOME ?? "", "~");
  const topLine = `${algebrica.bold("minimalDeLM")}  ${algebrica.muted(shortCwd)}`;
  const cardLines = [
    topLine,
    "",
    border(`╭${"─".repeat(INNER)}╮`),
    border(`│${" ".repeat(INNER)}│`),
  ];

  for (let i = 0; i < right.length; i++) {
    const l = algebrica.muted(padVisible(emblem[i] ?? "", LEFT_W));
    const r = padVisible(right[i] ?? "", RIGHT_W);
    cardLines.push(`${border("│")}  ${l}   ${r}  ${border("│")}`);
  }

  cardLines.push(border(`│${" ".repeat(INNER)}│`));
  cardLines.push(border(`╰${"─".repeat(INNER)}╯`));
  return cardLines.join("\n");
}

async function showIntroScreen(tui: TuiMainScreen): Promise<void> {
  while (true) {
    const action = await new Promise<string>((resolve) => {
      const root = new Container();
      root.addChild(new Text(formatTuiIntro(), 2, 1));
      const items: SelectItem[] = [
        { value: "start", label: "Start configuration", description: "Configure backend, provider/model, sandbox & agents" },
        { value: "help", label: "Commands & flags", description: "Show /help shortcuts and CLI options" },
        { value: "quit", label: "Quit", description: "Exit minimalDeLM" },
      ];
      const list = new SelectList(items, 3, selectTheme);
      list.onSelect = (item) => resolve(item.value);
      list.onCancel = () => resolve("quit");
      root.addChild(list);
      tui.clear();
      tui.addChild(root);
      tui.setFocus(list);
      tui.requestRender();
    });

    if (action === "help") {
      await showHelpScreen(tui);
      continue;
    }
    if (action === "quit") {
      tui.stop();
      process.exit(0);
    }
    return;
  }
}

export function formatTuiHelp(): string {
  return [
    formatHeaderLine(["Commands & Shortcuts"], 0),
    "",
    algebrica.bold("TUI Navigation"),
    `  ${algebrica.accent("↑ / ↓")}        Move selection`,
    `  ${algebrica.accent("Enter")}        Confirm selection or input`,
    `  ${algebrica.accent("Esc")}          Cancel / use default`,
    `  ${algebrica.accent("/help")}        Show this help screen in any text prompt`,
    "",
    algebrica.bold("CLI Commands & Flags"),
    `  ${algebrica.accent("./minimaldelm --tui")}                     Launch interactive TUI`,
    `  ${algebrica.accent("./minimaldelm \"<goal>\" --headless --json")} Non-interactive NDJSON run`,
    `  ${algebrica.accent("./minimaldelm export-replay <db> <out>")}  Export sanitized failure replay`,
    "",
    algebrica.bold("Key Options"),
    `  ${algebrica.muted("--nagents <1..32>")}               Peer workers (default: 3)`,
    `  ${algebrica.muted("--backend embedded|cli")}          Direct API or CLI subprocess`,
    `  ${algebrica.muted("--provider <name>")}               openai | anthropic | google | openrouter | ollama | llamacpp`,
    `  ${algebrica.muted("--model <id>")}                    Model ID or local preset (gemma4, mimo-v2.6, qwen3.5, kimi-k3)`,
    `  ${algebrica.muted("--sandbox docker|podman|bwrap|none")} Explicit bash sandbox (default: none)`,
    `  ${algebrica.muted("--max-cost-usd <usd>")}            Global spend cap`,
    `  ${algebrica.muted("--verify-semantic")}               Enable LLM semantic admission check`,
    "",
    algebrica.muted("Press Enter or Esc to return..."),
  ].join("\n");
}

async function showHelpScreen(tui: TuiMainScreen): Promise<void> {
  return new Promise((resolve) => {
    const root = new Container();
    root.addChild(new Text(formatTuiHelp(), 2, 1));
    const back = new Input({ prompt: "", placeholder: "Press Enter to continue" });
    back.onSubmit = () => resolve();
    back.onEscape = () => resolve();
    root.addChild(back);
    tui.clear();
    tui.addChild(root);
    tui.setFocus(back);
    tui.requestRender();
  });
}

async function promptInput(
  tui: TuiMainScreen,
  title: string,
  meta: string[],
  placeholder: string,
  masked = false,
): Promise<string> {
  while (true) {
    const val = await new Promise<string>((resolve) => {
      const root = new Container();
      root.addChild(new Text(formatHeaderLine(meta, 0), 2, 1));
      root.addChild(new Text(algebrica.bold(title), 2, 0));
      root.addChild(new Text(algebrica.muted("Type /help for commands • Enter to submit • Esc to skip"), 2, 0));
      root.addChild(new Spacer(1));
      const input = new Input({ prompt: algebrica.accent("› "), placeholder });
      input.onSubmit = (v) => resolve(v.trim());
      input.onEscape = () => resolve("");
      if (masked) {
        const origRender = input.render.bind(input);
        input.render = (w: number) => {
          const cur = input.getValue();
          if (!cur || cur === "/help") return origRender(w);
          return [`  ${algebrica.accent("› ")}${"*".repeat(Math.min(32, cur.length))}`];
        };
      }
      root.addChild(input);
      tui.clear();
      tui.addChild(root);
      tui.setFocus(input);
      tui.requestRender();
    });

    if (val === "/help") {
      await showHelpScreen(tui);
      continue;
    }
    return val;
  }
}

export interface InteractiveTuiResult {
  goal: string;
  config: SwarmConfig;
  openRouterRemainingUsd: number | null;
}

export async function runInteractiveSetupTui(baseConfig: SwarmConfig): Promise<InteractiveTuiResult> {
  const terminal = new ProcessTerminal();
  const tui = new TuiMainScreen(terminal);
  tui.start();

  try {
    await showIntroScreen(tui);

    const backendType = (await promptSelect(tui, "1. Execution Backend", [], [
      { value: "embedded", label: "embedded", description: "Direct LLM API via pi-ai / Ollama / OpenRouter" },
      { value: "cli", label: "cli", description: "Authenticated CLI subprocess (pi, claude, codex)" },
    ])) as "embedded" | "cli";

    let provider = baseConfig.backend.provider ?? "openai";
    let cliTool = baseConfig.backend.cliTool ?? "pi";
    let model = baseConfig.backend.model ?? "gpt-4o-mini";

    if (backendType === "cli") {
      cliTool = (await promptSelect(tui, "2. CLI Tool", [backendType], [
        { value: "pi", label: "pi", description: "Local Pi CLI (--mode rpc, isolated)" },
        { value: "claude", label: "claude", description: "Claude Code CLI" },
        { value: "codex", label: "codex", description: "Codex CLI" },
      ])) as "pi" | "claude" | "codex";
    } else {
      provider = await promptSelect(tui, "2. LLM Provider", [backendType], [
        { value: "openrouter", label: "openrouter", description: "Multi-model router + spend tracking" },
        { value: "openai", label: "openai", description: "OpenAI API" },
        { value: "anthropic", label: "anthropic", description: "Anthropic API" },
        { value: "google", label: "google", description: "Google Gemini API" },
        { value: "ollama", label: "ollama", description: "Local Ollama (127.0.0.1:11434)" },
        { value: "llamacpp", label: "llamacpp", description: "Local llama.cpp server (127.0.0.1:8080)" },
      ]);

      const modelChoices: SelectItem[] =
        provider === "ollama" || provider === "llamacpp"
          ? [
              ...LOCAL_MODEL_PRESETS.map((m) => ({ value: m, label: m, description: "Local preset (no pre-download)" })),
              { value: "__custom__", label: "custom", description: "Enter any model ID" },
            ]
          : [
              { value: "gpt-4o-mini", label: "gpt-4o-mini", description: "Fast default" },
              { value: "openai/gpt-4o-mini", label: "openai/gpt-4o-mini", description: "OpenRouter OpenAI" },
              { value: "anthropic/claude-3.5-sonnet", label: "anthropic/claude-3.5-sonnet", description: "OpenRouter Anthropic" },
              { value: "__custom__", label: "custom", description: "Enter any model ID" },
            ];

      const chosenModel = await promptSelect(tui, "3. Model Selection", [backendType, provider], modelChoices);
      model =
        chosenModel === "__custom__"
          ? (await promptInput(tui, "3b. Custom Model ID", [provider], "e.g. qwen3.5:32b")) || model
          : chosenModel;

      if (provider !== "ollama" && provider !== "llamacpp") {
        const hasEnvKey = Boolean(process.env.LLM_API_KEY);
        const keyInput = await promptInput(
          tui,
          hasEnvKey ? "4. LLM_API_KEY (detected in env, Enter to keep or override)" : "4. Enter LLM_API_KEY (in-memory only)",
          [provider, model],
          hasEnvKey ? "Press Enter to use existing LLM_API_KEY" : "sk-...",
          true,
        );
        if (keyInput) process.env.LLM_API_KEY = keyInput;
      }
    }

    // Explicit sandbox choice in mandated order: docker, podman, bwrap (plus none)
    const sandboxRuntime = (await promptSelect(
      tui,
      "5. Bash Sandbox Runtime (explicit choice)",
      [backendType, backendType === "cli" ? cliTool : provider],
      [
        ...SANDBOX_RUNTIMES.map((rt) => ({
          value: rt,
          label: rt,
          description:
            rt === "docker"
              ? "1 minimal hardened container (--network=none)"
              : rt === "podman"
                ? "1 minimal rootless container (--network=none)"
                : "Bubblewrap OS namespace jail",
        })),
        { value: "none", label: "none", description: "Disabled (default-deny bash)" },
      ],
    )) as SandboxRuntime;

    const nagentsRaw = await promptInput(tui, "6. Parallel Peer Agents (--nagents)", [sandboxRuntime], "3");
    const workers = Math.min(32, Math.max(1, Number.parseInt(nagentsRaw || "3", 10) || 3));

    let maxCostUsd: number | undefined;
    while (true) {
      const maxCostRaw = await promptInput(
        tui,
        "7. Max Cost Cap USD (optional, Enter for unlimited)",
        [`${workers} agents`],
        "e.g. 0.50",
      );
      if (!maxCostRaw) {
        maxCostUsd = undefined;
        break;
      }
      if (/^\d+(\.\d+)?$/.test(maxCostRaw)) {
        const parsedCost = Number(maxCostRaw);
        if (Number.isFinite(parsedCost) && parsedCost > 0) {
          maxCostUsd = parsedCost;
          break;
        }
      }
    }

    const goal =
      (await promptInput(
        tui,
        "8. Goal for the DeLM Swarm",
        [backendType === "cli" ? cliTool : `${provider}/${model}`, sandboxRuntime, `${workers} agents`],
        "Describe the task or research goal...",
      )) || "Compare 3 options with verifiable evidence";

    let openRouterRemainingUsd: number | null = null;
    if (provider === "openrouter" && process.env.LLM_API_KEY) {
      const status = await fetchOpenRouterKeyStatus(process.env.LLM_API_KEY);
      openRouterRemainingUsd = status?.limitRemainingUsd ?? null;
    }

    return {
      goal,
      openRouterRemainingUsd,
      config: {
        ...baseConfig,
        workers,
        maxCostUsd,
        sandbox: {
          runtime: sandboxRuntime,
          workspaceDir: baseConfig.sandbox?.workspaceDir ?? join(process.cwd(), "workspace"),
          image: baseConfig.sandbox?.image,
        },
        backend: {
          type: backendType,
          provider,
          model,
          cliTool,
        },
      },
    };
  } finally {
    tui.stop();
  }
}

export function createTuiApprovalHandler(): (req: ApprovalRequest) => Promise<ApprovalDecision> {
  return async (req) => {
    const terminal = new ProcessTerminal();
    const tui = new TuiMainScreen(terminal);
    tui.start();
    try {
      const choice = await promptSelect(
        tui,
        `[HITL] Approve ${req.toolName} for ${req.workerId} (${req.taskId})?`,
        [JSON.stringify(req.args).slice(0, 240)],
        [
          { value: "reject", label: "Reject", description: "Deny execution and notify worker" },
          { value: "approve", label: "Approve", description: "Execute tool and record evidence" },
        ],
        "reject",
      );
      return choice === "approve"
        ? { approved: true }
        : { approved: false, reason: "Rejected by human in TUI." };
    } finally {
      tui.stop();
    }
  };
}
