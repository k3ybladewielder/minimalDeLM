# Verification & Formal Model Checking

`minimalDeLM` combines static typechecking, unit/integration tests, E2E scenarios, property-based testing, security regression tests, replay tests, and formal model checking.

---

## Automated Checks

```bash
# TypeScript static typecheck
./.bun/bin/bun x tsc --noEmit

# Full test suite
./.bun/bin/bun test
```

* **TypeScript (`tsc --noEmit`):** 0 errors
* **Test Suite (`bun test`):** 54/54 passing (1,321 assertions across 10 files)

---

## Test & Verification Layers

1. **Unit & Integration (`tests/store-admission.test.ts`, `tests/mcp-watchdog-worker.test.ts`):**
   * Atomic `claimTask()` with LPT (`weight DESC`) and `depends_on` ordering.
   * `AdmissionGate` structural checks and `base_seq` optimistic concurrency conflicts.
   * `McpGateway` default-deny policy and lazy server connection against `mcp.config.json`.
   * `TaskWatchdog` loop detection and `incomplete` state enforcement.
   * `CliBackend` isolated command generation (`pi`, `claude`, `codex`) and `--nagents 3` CLI parsing.

2. **Providers & Cost Management (`tests/providers-cost.test.ts`):**
   * `openrouter`, `ollama`, and `llamacpp` registration with presets (`gemma4`, `mimo-v2.6`, `qwen3.5`, `kimi-k3`) and dynamic custom model IDs.
   * SQLite `cost_usd` tracking and `TaskWatchdog` abort on `--max-cost-usd`.

3. **Sandbox Isolation (`tests/sandbox.test.ts`):**
   * Explicit `docker`, `podman`, `bwrap` ordering and fail-closed startup when missing.
   * Hardened container flags (`--network=none`, `--read-only`, `--cap-drop=ALL`, `--pids-limit=64`) and HITL gating for `sandbox_bash`.

4. **TUI & Headless / JSON Modes (`tests/tui-headless.test.ts`):**
   * `--headless`, `--json`, `--tui`, and `--auto-approve-hitl` flag parsing.
   * Fail-closed HITL handler in headless mode and TUI cancel (`Esc`) fail-closed rejection.
   * Algebrica dot navigation, `/help` command summary, Step 0 decentralized workflow intro card (dynamic release version), and live DeLM swarm snapshot rendering.

5. **Context Rot Compaction & Replays (`tests/replays/replay.test.ts`):**
   * `compactAgentMessages` preserving initial prompt, cited `evidence_ids`, and tail messages.
   * `exportReplayFromDb` secret redaction (`Bearer`, `Basic`, `sk-`, `ghp_`, `github_pat_`, `AIza`, `AKIA`, `xox*`, URL credentials, `key/token/secret/password=...`) across tasks, gists, and failure evidence, plus `replayFixture` verification.

6. **General-Purpose E2E Scenarios (`tests/e2e.test.ts`):**
   * Research & Comparative Matrix (3 parallel role-free agents), Log/Ticket Triage + HITL, Documentation Audit with paginated `unfold_evidence` + `contested` propagation, and HTTP Board MCP Server Bearer auth.

7. **Security Audit Regressions (`tests/security.test.ts`):**
   * Failure evidence rejection, sibling branch isolation, scoped Bearer token session binding (`403`), lease ownership & expiry checks, self-attestation blocking, and cyclic `depends_on` termination.
   * Selective `bwrap` `--ro-bind` (no host `/` or `$HOME`), isolated default `./workspace`, strict `--max-cost-usd` rejection (`0`, negative, malformed), `supersedesGistId` validation (`pending` / already-`superseded`), `spawnTasks` cross-branch `depends_on` blocking, and `ollama`/`llamacpp` key isolation.

8. **Property-Based Testing (`tests/properties.test.ts` with `fast-check`):**
   * Task conservation, LPT weight ordering, strict default-deny, and monotonic `seq`.

9. **Formal Verification (`tests/formal-verification.test.ts` with `@ts-model-checker/core`):**
   Six TLA+-style state-space models verified (`PASSED`) for Safety (`□P`) and Liveness (`◇P`):
   * `DeLMAtomicClaimAndConvergence`
   * `DeLMOptimisticConcurrency`
   * `DeLMAdmissionGatePipeline`
   * `DeLMMcpDefaultDenyAndHitl`
   * `DeLMWatchdogAndProcessLifecycle`
   * `DeLMSandboxLifecycleAndFailClosed`
