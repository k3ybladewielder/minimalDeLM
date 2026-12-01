# minimalDeLM

A minimalist, general-purpose, role-free AI agent swarm harness built on Bun, SQLite, MCP, and the Pi toolkit, implementing the DeLM (Decentralized Language Models, [arXiv:2606.10662](https://arxiv.org/abs/2606.10662)) architecture.


Unlike centralized systems, which designate a "coordinator" to delegate or refine tasks for other agents, the DeLM framework eliminates the central coordinator and operates using homogeneous peer agents (with no predefined roles). These agents asynchronously pull subtasks from a shared global queue and collaborate via a "Shared Verified Context"—a framework in which every update is accepted only after being condensed into "compact gists" and verified against supporting evidence—thereby avoiding communication bottlenecks and "idle bubbles."

```mermaid
sequenceDiagram
    autonumber
    participant User as CLI / Demand
    participant Queue as Task Queue (SQLite)
    participant Peers as Parallel Peer Agents (--nagents 3)
    participant Context as Shared Verified Context

    User->>Queue: Initialize goal (root task)
    loop Async until queue is empty
        Peers->>Queue: claim_task() (LPT + lease)
        Context-->>Peers: read_context() (reachable gists)
        opt More subtasks needed
            Peers->>Queue: delm_spawn_tasks(T1, T2, T3)
        end
        Note over Peers: Execute via Default-Deny MCP (+ HITL if needed)
        Peers->>Context: delm_publish_gist(gist, evidence_ids, base_seq)
        Note right of Context: Admission Gate (structural + CAS + optional semantic)
    end
    Context-->>User: Final Verified Gists
```

---

## Key Principles

* **Decentralized & Role-Free:** No central orchestrator, no `team-lead`, and no fixed agent personas (*Planner*, *Coder*, *Reviewer*). All `--nagents` workers are identical peers pulling from a shared queue.
* **General-Purpose + Optional Hardened Sandbox:** Built-in host coding tools are omitted by default. External tools enter via **Default-Deny MCP**, and `bash` is available only via explicit `--sandbox docker|podman|bwrap` (1 minimal container/jail per session, HITL-gated by default).
* **Editorial TUI + Headless Automation:** Includes a minimal `@earendil-works/pi-tui` interface (`--tui`, styled with `design-algebrica`) plus single-call `--headless` / `--json` execution.
* **Multi-Provider & Local Models:** Supports OpenAI, Anthropic, Google, **OpenRouter** (with `--max-cost-usd` budget caps & key balance check), and local **Ollama** / **llama.cpp** presets (`gemma4`, `mimo-v2.6`, `qwen3.5`, `kimi-k3`), as well as **authenticated CLI subprocesses** (`pi --mode rpc`, `claude -p`, `codex exec`).
* **Context-Rot Resistant & Replayable:** Combines DeLM *compact gists* with intra-turn context compaction and secret-redacted production failure replays (`export-replay`).

---

## Quickstart

Everything (including **Bun** and **Pi**) is installed locally inside the repository:

### Option A: Interactive TUI (`--tui`)

Launch the minimal Algebrica-styled TUI to configure backend, provider, model/preset, masked `LLM_API_KEY`, explicit sandbox (`docker` | `podman` | `bwrap` | `none`), `--nagents`, and `--max-cost-usd`:

```bash
./minimaldelm --tui
```

### Option B: Direct LLM API / OpenRouter / Local Models (`--backend embedded`)

Export your provider API key once using the provider-agnostic `LLM_API_KEY` variable (provider-specific variables like `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` are also supported as fallbacks), then run via `./minimaldelm`:

```bash
export LLM_API_KEY="your-key"

# OpenRouter with spend cap
./minimaldelm \
  "Compare 4 vector databases on price, license, and latency" \
  --nagents 3 \
  --provider openrouter \
  --model openai/gpt-4o-mini \
  --max-cost-usd 0.50 \
  --mcp mcp.config.json

# Local Ollama or llama.cpp (no key, no pre-download; presets: gemma4, mimo-v2.6, qwen3.5, kimi-k3)
./minimaldelm "Compare 4 vector databases" --nagents 3 --provider ollama --model qwen3.5

# Headless CI / automation with explicit bwrap sandbox
./minimaldelm "Verify workspace scripts" --sandbox bwrap --headless --json
```

### Option C: Authenticated CLI (`--backend cli`)

Authenticate the local **Pi** CLI (or use an already logged-in `claude` / `codex` CLI):

```bash
# 1. Sign in with your provider account (or check status)
./node_modules/.bin/pi auth login openai-codex
./node_modules/.bin/pi auth check --provider openai-codex

# 2. Run minimalDeLM using the authenticated Pi CLI in isolated RPC mode
./minimaldelm \
  "Audit docs for outdated claims" \
  --nagents 3 \
  --backend cli \
  --cli pi

# Or using Claude Code / Codex CLI already logged in on your machine:
./minimaldelm "Audit docs" --nagents 3 --backend cli --cli claude
./minimaldelm "Audit docs" --nagents 3 --backend cli --cli codex
```

See [`docs/getting-started.md`](docs/getting-started.md) for all flags, `mcp.config.json` format, and why `minimalDeLM` uses a streaming CLI instead of a full-screen TUI.

---

## Project Layout

```text
src/
  types.ts             # Shared types & backend interfaces
  store.ts             # bun:sqlite Board (tasks, evidence, gists, cost_usd, LPT, leases)
  providers.ts         # OpenRouter + local Ollama/llama.cpp providers & presets
  sandbox.ts           # Minimal single-container/jail bash sandbox (docker, podman, bwrap)
  admission.ts         # Parallel Admission Gate (structural + base_seq CAS + semantic)
  mcp.ts               # Singleton Default-Deny MCP Gateway + HTTP Board MCP + HITL
  compaction.ts        # Intra-turn context-rot compaction
  replay.ts            # Secret-redacted failure replay exporter & runner
  tui.ts               # Algebrica-styled @earendil-works/pi-tui interface
  watchdog.ts          # Stall, timeout, loop, token/cost budget, and lease sweeper
  backends/
    embedded.ts        # Pi Embedded Core (pi-agent-core + pi-ai)
    cli.ts             # Isolated CLI subprocesses (pi --mode rpc, claude, codex)
  worker.ts            # Homogeneous role-free worker loop
  index.ts             # CLI entrypoint (--nagents 3, --tui, --headless, --json)
tests/
  store-admission.test.ts
  mcp-watchdog-worker.test.ts
  providers-cost.test.ts
  sandbox.test.ts
  tui-headless.test.ts
  e2e.test.ts
  security.test.ts             # Security audit regression tests
  properties.test.ts           # Property-based tests (fast-check)
  formal-verification.test.ts  # Full-system model checking (ts-model-checker)
  replays/replay.test.ts       # Production failure replay tests
```

---

## Documentation (`docs/`)

* [**Getting Started & Usage**](docs/getting-started.md)
* [**Architecture**](docs/architecture.md)
* [**Verification & Formal Model Checking**](docs/verification.md)

---

## Contributing

Contributions are welcome! Feel free to open issues, propose improvements via pull requests, or add new general-purpose MCP integrations and verification scenarios. When opening a PR, please follow the [Pull Request Template](.github/pull_request_template.md) and ensure `./.bun/bin/bun test` and `./.bun/bin/bun x tsc --noEmit` pass before submitting.
