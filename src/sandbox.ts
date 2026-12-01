import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";

export const SANDBOX_RUNTIMES = ["docker", "podman", "bwrap"] as const;
export type SandboxRuntime = "none" | (typeof SANDBOX_RUNTIMES)[number];

export interface SandboxOptions {
  runtime: SandboxRuntime;
  workspaceDir: string;
  image?: string;
}

export interface SandboxExecResult {
  exitCode: number;
  output: string;
  timedOut: boolean;
}

export class SandboxRunner {
  readonly runtime: SandboxRuntime;
  readonly workspaceDir: string;
  readonly image: string;
  private containerName: string | null = null;
  private startedDockerUserUnit: string | null = null;

  constructor(opts: SandboxOptions) {
    this.runtime = opts.runtime;
    this.workspaceDir = opts.workspaceDir;
    this.image = opts.image ?? "alpine:3.20";
  }

  buildContainerCreateArgs(containerName: string): string[] {
    return [
      "run",
      "-d",
      "--rm",
      "--name",
      containerName,
      "--network=none",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,noexec,nosuid,size=64m",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=64",
      "--memory=512m",
      "-v",
      `${this.workspaceDir}:/workspace:rw`,
      "-w",
      "/workspace",
      this.image,
      "sleep",
      "infinity",
    ];
  }

  buildExecCommand(command: string): { bin: string; args: string[] } {
    if (this.runtime === "docker" || this.runtime === "podman") {
      if (!this.containerName) {
        throw new Error(`Sandbox container for ${this.runtime} has not been started.`);
      }
      return {
        bin: this.runtime,
        args: ["exec", this.containerName, "/bin/sh", "-c", command],
      };
    }

    if (this.runtime === "bwrap") {
      const roPaths = ["/usr", "/bin", "/lib", "/lib64", "/sbin", "/etc/ssl", "/etc/ca-certificates", "/etc/resolv.conf", "/etc/hosts"];
      const roBinds: string[] = [];
      for (const p of roPaths) {
        if (existsSync(p)) {
          roBinds.push("--ro-bind", p, p);
        }
      }
      return {
        bin: "bwrap",
        args: [
          "--unshare-all",
          "--die-with-parent",
          ...roBinds,
          "--dev",
          "/dev",
          "--proc",
          "/proc",
          "--tmpfs",
          "/tmp",
          "--bind",
          this.workspaceDir,
          "/workspace",
          "--chdir",
          "/workspace",
          "--",
          "/bin/sh",
          "-c",
          command,
        ],
      };
    }

    throw new Error("SandboxRunner cannot execute when runtime is 'none'.");
  }

  private async ensureDockerDaemonRunning(): Promise<void> {
    const probe = await this.runProcess("docker", ["info", "--format", "{{.ServerVersion}}"], 5_000);
    if (probe.exitCode === 0) return;

    // Try user-level systemd units (Docker Desktop or rootless Docker) without sudo
    for (const unit of ["docker-desktop", "docker"]) {
      const check = await this.runProcess("systemctl", ["--user", "list-unit-files", `${unit}.service`], 3_000);
      if (check.exitCode === 0 && check.output.includes(unit)) {
        const started = await this.runProcess("systemctl", ["--user", "start", unit], 15_000);
        if (started.exitCode === 0) {
          this.startedDockerUserUnit = unit;
          for (let i = 0; i < 15; i++) {
            const ready = await this.runProcess("docker", ["info", "--format", "{{.ServerVersion}}"], 3_000);
            if (ready.exitCode === 0) return;
            await new Promise((r) => setTimeout(r, 1_000));
          }
        }
      }
    }
  }

  async start(): Promise<void> {
    if (this.runtime === "none") return;
    mkdirSync(this.workspaceDir, { recursive: true });

    const resolved = Bun.which(this.runtime);
    if (!resolved) {
      throw new Error(
        `Requested sandbox runtime "${this.runtime}" is not installed or not in PATH (fail-closed, no host fallback).`,
      );
    }

    if (this.runtime === "docker") {
      await this.ensureDockerDaemonRunning();
    }

    if (this.runtime === "docker" || this.runtime === "podman") {
      const name = `minimaldelm-sb-${randomUUID().slice(0, 8)}`;
      const res = await this.runProcess(this.runtime, this.buildContainerCreateArgs(name), 30_000);
      if (res.exitCode !== 0) {
        const hint =
          res.output.includes("docker.sock") || res.output.includes("Cannot connect") || res.output.includes("connection refused")
            ? ` (Could not auto-start ${this.runtime}. Start Docker Desktop with 'systemctl --user start docker-desktop' or use --sandbox bwrap / --sandbox none.)`
            : "";
        throw new Error(`Failed to start ${this.runtime} sandbox container${hint}: ${res.output}`);
      }
      this.containerName = name;
    }
  }

  async exec(command: string, timeoutMs = 30_000): Promise<SandboxExecResult> {
    if (this.runtime === "none") {
      throw new Error("Sandbox bash is disabled when sandbox runtime is 'none'.");
    }
    const { bin, args } = this.buildExecCommand(command);
    return this.runProcess(bin, args, timeoutMs);
  }

  async stop(): Promise<void> {
    if (this.containerName) {
      const name = this.containerName;
      this.containerName = null;
      if (this.runtime === "docker" || this.runtime === "podman") {
        await this.runProcess(this.runtime, ["rm", "-f", name], 10_000).catch(() => undefined);
      }
    }
    if (this.startedDockerUserUnit) {
      const unit = this.startedDockerUserUnit;
      this.startedDockerUserUnit = null;
      await this.runProcess("systemctl", ["--user", "stop", unit], 10_000).catch(() => undefined);
    }
  }

  private runProcess(bin: string, args: string[], timeoutMs: number): Promise<SandboxExecResult> {
    return new Promise((resolve) => {
      const safeEnv: Record<string, string> = {
        PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
        HOME: this.runtime === "bwrap" ? "/tmp" : (process.env.HOME ?? "/tmp"),
        LANG: process.env.LANG ?? "C.UTF-8",
      };
      if (this.runtime !== "bwrap") {
        for (const k of ["DOCKER_HOST", "DOCKER_CONTEXT", "XDG_RUNTIME_DIR", "CONTAINER_HOST"]) {
          if (process.env[k]) safeEnv[k] = process.env[k]!;
        }
      }
      const child = spawn(bin, args, {
        stdio: ["ignore", "pipe", "pipe"],
        env: safeEnv,
      });

      let output = "";
      let timedOut = false;
      const append = (chunk: Buffer) => {
        if (output.length < 32_000) {
          output += chunk.toString("utf8").slice(0, 32_000 - output.length);
        }
      };

      child.stdout?.on("data", append);
      child.stderr?.on("data", append);

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, output: err.message, timedOut });
      });

      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ exitCode: code ?? 1, output: output.trim(), timedOut });
      });
    });
  }
}
