# Architecture

`minimalDeLM` implements a **decentralized, role-free multi-agent harness** inspired by **DeLM** (*Decentralized Language Models*, [arXiv:2606.10662](https://arxiv.org/abs/2606.10662)) and built on the **Pi** toolkit (`@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`, `@earendil-works/pi-coding-agent`, `@earendil-works/pi-tui`).

---

## System Overview

```text
+-----------------------------------------------------------------------------+
|                        minimalDeLM HOST (Bun Runtime)                       |
|                                                                             |
|  +-----------------------+  +--------------------+  +--------------------+  |
|  |   BOARD (bun:sqlite)  |  |   ADMISSION GATE   |  |  WATCHDOG (Vigia)  |  |
|  | - tasks (LPT + lease) |  |  Promise.all:      |  | - stall / timeout  |  |
|  | - gists (seq + delta) |  |  1. evidence_ids   |  | - loop detection   |  |
|  | - evidence (raw log)  |  |  2. base_seq (CAS) |  | - tokens & $ cost  |  |
|  | - cost_usd tracking   |  |  3. semantic (opt) |  | - incomplete state |  |
|  +-----------+-----------+  +--------------------+  +--------------------+  |
|              |                                                              |
|  +-----------v-----------------------------------------------------------+  |
|  |      MCP GATEWAY SINGLETON (Default-Deny + HITL + sandbox_bash)       |  |
|  |   Optional 1-container Sandbox (explicit: docker | podman | bwrap)    |  |
|  +-----------+-----------------------------------------------+-----------+  |
|              |                                               |              |
|  +-----------v-------------------+           +---------------v-----------+  |
|  |   BACKEND: "embedded"         |           |   BACKEND: "cli"          |  |
|  |  pi-agent-core + pi-ai        |           |  pi --mode rpc            |  |
|  |  OpenAI/Anthropic/Google/     |           |  claude -p / codex exec   |  |
|  |  OpenRouter/Ollama/llama.cpp  |           |  (via local Board MCP)    |  |
|  +-------------------------------+           +---------------------------+  |
+-----------------------------------------------------------------------------+
```

---

## Core Components

### 1. Shared Board & Global Task Queue (`src/store.ts`)
Backed by `bun:sqlite` in `WAL` mode:
- **`tasks`:** Asynchronous queue with `depends_on` dependency resolution, `weight` (`1..3`) for **Longest Processing Time first (LPT)** scheduling, `lease_expires_at` for crash/stall recovery, and `tokens_used` / `cost_usd` accounting. Claims execute inside `BEGIN IMMEDIATE` transactions.
- **`evidence`:** Append-only log of raw MCP tool outputs, `sandbox_bash` outputs, and failure traces.
- **`gists`:** *Shared Verified Context* storing compact 3–5 line summaries linked to mandatory `evidence_ids`, ordered by a monotonic global `seq`, with `supersedes_gist_id` propagating `contested` to downstream dependents.
- **Event-driven wakeups:** Idle workers sleep on `store.onWakeup(...)` instead of polling.

### 2. The 5 DeLM Coordination Primitives (`src/mcp.ts`)
Every peer worker receives the same minimal system prompt and 5 coordination tools:
1. `delm_spawn_tasks` — decompose a task into parallel subtasks on the global queue.
2. `delm_read_context` — read only **reachable** verified gists (ancestors, dependencies, children) plus recent deltas (`seq > since_seq`).
3. `delm_unfold_evidence` — inspect reachable raw `evidence.content` on demand with `offset`/`limit` pagination.
4. `delm_record_evidence` — record a verified synthesis note.
5. `delm_publish_gist` — submit a compact gist to the Admission Gate (optionally marking the task `done`).

### 3. Parallel Admission Gate (`src/admission.ts`)
- **Structural:** validates non-empty summary, active lease ownership (`claimed_by` + non-expired `lease_expires_at`), reachable non-error `evidence_ids`, and external evidence when MCP tools are active.
- **Optimistic Concurrency (`base_seq` CAS):** checked both before and atomically inside `BoardStore.insertGist`'s `tx.immediate()`.
- **Semantic (optional `--verify-semantic`):** off by default; uses `pi-ai` after structural and CAS checks pass.

### 4. Providers & Spend Management (`src/providers.ts`)
- Registers built-in cloud providers (including `openrouter`) plus keyless local OpenAI-compatible providers (`ollama` at `127.0.0.1:11434/v1` and `llamacpp` at `127.0.0.1:8080/v1`) with presets (`gemma4`, `mimo-v2.6`, `qwen3.5`, `kimi-k3`).
- `fetchOpenRouterKeyStatus()` queries `GET https://openrouter.ai/api/v1/key` to surface remaining key credit in the TUI.

### 5. Minimal `bash` Sandbox (`src/sandbox.ts`) & Default-Deny MCP Gateway (`src/mcp.ts`)
- `McpGateway` connects **once per process** (singleton) with sanitized environment variables, exposing only `policy.allow` and `policy.hitl` tools.
- `SandboxRunner` requires explicit runtime selection (`docker`, `podman`, or `bwrap` — fail-closed if missing). Container modes run **1 minimal hardened container per session** (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--pids-limit=64`, `--memory=512m`) and expose `sandbox_bash` gated by HITL by default.

### 6. TUI (`src/tui.ts`), Intra-Turn Compaction (`src/compaction.ts`) & Replays (`src/replay.ts`)
- **`src/tui.ts`:** Built on `@earendil-works/pi-tui`.
- **`src/compaction.ts`:** `compactAgentMessages` hooks into `Agent.transformContext` to mitigate intra-turn context rot beyond 24 messages while preserving cited `evidence_ids` and the latest 8 messages.
- **`src/replay.ts`:** `exportReplayFromDb` exports secret-redacted production failures into deterministic regression fixtures tested by `replayFixture`.
