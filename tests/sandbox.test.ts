import { describe, expect, test } from "bun:test";
import { parseSwarmCliArgs } from "../src/index.ts";
import { McpGateway } from "../src/mcp.ts";
import { SANDBOX_RUNTIMES, SandboxRunner } from "../src/sandbox.ts";
import { BoardStore } from "../src/store.ts";

describe("Fase B: Minimal Sandbox (docker, podman, bwrap)", () => {
  test("SANDBOX_RUNTIMES preserves explicit order: docker, podman, bwrap", () => {
    expect([...SANDBOX_RUNTIMES]).toEqual(["docker", "podman", "bwrap"]);
  });

  test("SandboxRunner builds hardened container args for docker and podman", () => {
    for (const rt of ["docker", "podman"] as const) {
      const sb = new SandboxRunner({ runtime: rt, workspaceDir: "/tmp/ws" });
      const args = sb.buildContainerCreateArgs("sb-test");
      expect(args).toContain("--network=none");
      expect(args).toContain("--read-only");
      expect(args).toContain("--cap-drop=ALL");
      expect(args).toContain("--security-opt=no-new-privileges");
      expect(args).toContain("--pids-limit=64");
      expect(args).toContain("/tmp/ws:/workspace:rw");
    }
  });

  test("SandboxRunner builds isolated bwrap command", () => {
    const sb = new SandboxRunner({ runtime: "bwrap", workspaceDir: "/tmp/ws" });
    const cmd = sb.buildExecCommand("echo ok");
    expect(cmd.bin).toBe("bwrap");
    expect(cmd.args).toContain("--unshare-all");
    expect(cmd.args).toContain("--die-with-parent");
    expect(cmd.args).toContain("/tmp/ws");
  });

  test("SandboxRunner fails closed when chosen runtime is missing", async () => {
    // podman is not installed in this environment
    if (!Bun.which("podman")) {
      const sb = new SandboxRunner({ runtime: "podman", workspaceDir: "/tmp/ws" });
      await expect(sb.start()).rejects.toThrow("fail-closed");
    }
  });

  test("McpGateway.attachSandbox gates sandbox_bash behind HITL unless explicitly allowed", async () => {
    const store = new BoardStore(":memory:");
    const root = store.createRootTask("Sandbox test");
    const gw = new McpGateway(
      { servers: {}, policy: { allow: [], hitl: [] } },
      async () => ({ approved: false, reason: "Rejected in test" }),
    );
    const sb = new SandboxRunner({ runtime: "docker", workspaceDir: "/tmp/ws" });
    gw.attachSandbox(sb);

    expect(gw.getTier("sandbox_bash")).toBe("hitl");
    const res = await gw.executeTool(store, "w-1", root.id, "sandbox_bash", { command: "ls" });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("Rejected in test");
    store.close();
  });

  test("parseSwarmCliArgs validates explicit --sandbox choice", () => {
    expect(parseSwarmCliArgs(["--sandbox", "docker", "G"]).config.sandbox?.runtime).toBe("docker");
    expect(parseSwarmCliArgs(["--sandbox", "podman", "G"]).config.sandbox?.runtime).toBe("podman");
    expect(parseSwarmCliArgs(["--sandbox", "bwrap", "G"]).config.sandbox?.runtime).toBe("bwrap");
    expect(() => parseSwarmCliArgs(["--sandbox", "invalid", "G"])).toThrow();
  });
});
