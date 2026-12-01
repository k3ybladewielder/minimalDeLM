# Getting Started & Usage

`minimalDeLM` supports both an **interactive editorial TUI** (inspired by `design-algebrica`, powered by `@earendil-works/pi-tui`) and a **single-call headless/JSON CLI** for scripts, cron jobs, and CI pipelines.

---

## Prerequisites

All dependencies (including **Bun** and **Pi**) are installed **locally** inside the repository:

```bash
# Optional: add local Bun to your current shell PATH so you can type `bun` directly
export PATH="$PWD/.bun/bin:$PATH"

# Local Bun runtime
bun --version

# Install JS/TS dependencies (already configured if cloned with bun.lock)
bun install
```

---

## Running a Swarm

Use the `./minimaldelm` wrapper script (no need to type `./.bun/bin/bun run src/index.ts`):

### 1. Interactive TUI Mode (`--tui`)

Running `./minimaldelm` in a terminal with no goal (or passing `--tui`) launches the **Algebrica-styled setup & live DeLM panel**:
- **Step 0 (Overview):** displays the decentralized task-resolution diagram, current release version, and `/help` shortcut.
- **Configuration First:** select **Backend** (`embedded` or `cli`), **Provider** (`openrouter`, `openai`, `anthropic`, `google`, `ollama`, `llamacpp`), and **Model** (including local presets `gemma4`, `mimo-v2.6`, `qwen3.5`, `kimi-k3` or custom IDs).
- Enter **`LLM_API_KEY`** with masked input in memory (or reuse the ambient environment variable).
- Explicitly choose **Sandbox Runtime** in order: **`docker`**, **`podman`**, **`bwrap`**, or **`none`**.
- Configure `--nagents` (default `3`), optional positive `--max-cost-usd`, and finally your **Goal** (with fail-closed HITL rejection on `Esc`).

```bash
./minimaldelm --tui
```

### 2. Embedded Mode (API Keys, OpenRouter, or Local Models)

Export `LLM_API_KEY` once (or use provider-specific env vars like `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY` as fallbacks):

```bash
export LLM_API_KEY="your-key"

# OpenAI / Anthropic / Google / OpenRouter with cost cap
./minimaldelm "<goal>" \
  --nagents 3 \
  --provider openrouter \
  --model openai/gpt-4o-mini \
  --max-cost-usd 0.50

# Local Ollama (http://127.0.0.1:11434/v1) or llama.cpp (http://127.0.0.1:8080/v1) — no pre-download
./minimaldelm "<goal>" --nagents 3 --provider ollama --model qwen3.5
./minimaldelm "<goal>" --nagents 3 --provider llamacpp --model gemma4
```

### 3. Authenticated CLI Mode (`--backend cli`)

If you prefer using an existing subscription/OAuth login instead of API keys:

```bash
# Authenticate the local Pi CLI (OAuth browser login or --no-browser)
./node_modules/.bin/pi auth login <provider>
./node_modules/.bin/pi auth check --provider <provider>

# Run minimalDeLM with the authenticated local Pi CLI
./minimaldelm "<goal>" --nagents 3 --backend cli --cli pi

# Or with Claude Code / Codex CLI already authenticated on your machine
./minimaldelm "<goal>" --nagents 3 --backend cli --cli claude
./minimaldelm "<goal>" --nagents 3 --backend cli --cli codex
```

`CliBackend` runs each subprocess in an isolated temporary directory (preserving your Pi `auth.json` read-only) so global CLI configs and sessions are never modified.

### 4. Headless & JSON Automation Mode (`--headless` / `--json`)

For scripts and CI, run in a single non-interactive call:

```bash
./minimaldelm "<goal>" --nagents 3 --headless --json
```

* `--headless` enforces **fail-closed HITL** (any `hitl` tool call is automatically rejected instead of blocking `stdin`), unless `--auto-approve-hitl` is explicitly passed.
* `--json` emits structured NDJSON events (`swarm_started`, `swarm_done`) to `stdout`.

---

## CLI Options

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--nagents <N>` | `3` | Number of parallel role-free peer workers to spawn (1–32). |
| `--backend <type>` | `embedded` | Worker execution backend: `embedded` or `cli`. |
| `--provider <name>` | `openai` | LLM provider (`openai`, `anthropic`, `google`, `openrouter`, `ollama`, `llamacpp`). |
| `--model <id>` | `gpt-4o-mini` | Model ID or local preset (`gemma4`, `mimo-v2.6`, `qwen3.5`, `kimi-k3`). |
| `--cli <tool>` | `pi` | Target CLI binary when `--backend cli` (`pi`, `claude`, `codex`). |
| `--sandbox <rt>` | `none` | Explicit `bash` sandbox runtime: `docker`, `podman`, `bwrap`, or `none` (fail-closed if missing). |
| `--sandbox-image <img>` | `alpine:3.20` | Container image used for `docker` or `podman` sandbox. |
| `--sandbox-workspace <dir>` | `./workspace` | Isolated host directory mounted at `/workspace` (must not contain `--db` or `--mcp`). |
| `--max-cost-usd <usd>` | *(unlimited)* | Strictly positive global USD spend cap enforced by `TaskWatchdog` (rejects `0`/negative/invalid values). |
| `--mcp <path>` | *(none)* | Path to `mcp.config.json` defining MCP servers and `allow`/`hitl` policies. |
| `--db <path>` | `minimaldelm.db` | SQLite database file for the DeLM Board. |
| `--verify-semantic` | `false` | Enable optional LLM-based semantic verification inside the Admission Gate. |
| `--tui` | `false` | Launch the interactive Algebrica-styled TUI. |
| `--headless` | `false` | Force non-interactive mode (fail-closed HITL). |
| `--json` | `false` | Emit structured NDJSON output. |
| `--auto-approve-hitl` | `false` | Explicitly auto-approve `hitl` tools in headless mode. |

---

## Sandboxed `bash` (`docker`, `podman`, `bwrap`)

By default (`--sandbox none`), `bash` is disabled. When you explicitly pass `--sandbox docker`, `--sandbox podman`, or `--sandbox bwrap`:
- **`docker`:** spawns **1 single minimal container per session** (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges`, `--pids-limit=64`, `--memory=512m`, `/workspace` bind mount). Requires the Docker background daemon (`dockerd` / Docker Desktop). When `--sandbox docker` is selected, `minimalDeLM` automatically attempts to start `docker-desktop` or `docker` via `systemctl --user` (and stops it on exit if it started it):
  ```bash
  # Manual control for Docker Desktop (user service):
  systemctl --user start docker-desktop
  systemctl --user stop docker-desktop

  # Or system-wide dockerd (when installed as a system service):
  sudo systemctl start docker
  sudo systemctl stop docker
  ```
- **`podman`:** spawns **1 single minimal rootless container per session** with the same hardened flags, **without requiring a background daemon**.
- **`bwrap` (`bubblewrap`):** runs each command inside a `bubblewrap` OS namespace jail (`--unshare-all --die-with-parent`) with selective read-only OS binds (no host `/` or `$HOME` exposure), **without requiring any background daemon**.
- **Fail-closed:** if the chosen runtime binary is not installed (or the Docker daemon is not running), startup fails immediately without falling back to the host.
- **HITL by default:** `sandbox_bash` requires human approval unless explicitly added to `policy.allow` in `mcp.config.json`.

---

## Configuring MCP Tools (*Default-Deny*)

By default, **zero external MCP tools are permitted**. The repository ships with a default [`mcp.config.json`](../mcp.config.json) pre-configured with standard Tucano-inspired integrations (`github`, `gitlab`, `linear`, `jira`, `slack`, `notion`, `figma`, `sentry`, `datadog`), all **denied by default** (`allow: []`, `hitl: []`).

Unused servers are **not** spawned on startup. To enable specific tools, add them explicitly to `policy.allow` (auto-execute) or `policy.hitl` (human approval required).

---

## Exporting Production Replays

To turn failed or incomplete runs into deterministic regression fixtures (with `Bearer`, `Basic`, `sk-`, `ghp_`, `github_pat_`, `AIza`, `AKIA`, `xox*`, URL credentials, and `key/token/secret/password=...` redacted across tasks, gists, and failure evidence):

```bash
./minimaldelm export-replay minimaldelm.db tests/replays/my-bug.json
```

---

## Running Tests & Typecheck

```bash
./.bun/bin/bun test
./.bun/bin/bun x tsc --noEmit
```
