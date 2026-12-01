import { describe, expect, test } from "bun:test";
import { parseSwarmCliArgs } from "../src/index.ts";
import { createSwarmModels, LOCAL_MODEL_PRESETS, resolveModelForRun } from "../src/providers.ts";
import { BoardStore } from "../src/store.ts";
import { TaskWatchdog } from "../src/watchdog.ts";

describe("Fase A: Providers (OpenRouter, Ollama, llama.cpp) & Cost Caps", () => {
  test("createSwarmModels registers openrouter, ollama, and llamacpp with local presets", () => {
    const models = createSwarmModels();
    const providerIds = models.getProviders().map((p) => p.id);
    expect(providerIds).toContain("openrouter");
    expect(providerIds).toContain("ollama");
    expect(providerIds).toContain("llamacpp");

    for (const preset of LOCAL_MODEL_PRESETS) {
      expect(resolveModelForRun(models, "ollama", preset)?.id).toBe(preset);
      expect(resolveModelForRun(models, "llamacpp", preset)?.id).toBe(preset);
    }

    // Custom local model IDs resolve dynamically without pre-downloading
    const custom = resolveModelForRun(models, "ollama", "my-custom-gguf:latest");
    expect(custom?.provider).toBe("ollama");
    expect(custom?.api).toBe("openai-completions");
  });

  test("BoardStore tracks cost_usd and TaskWatchdog aborts when maxCostUsd is reached", async () => {
    const store = new BoardStore(":memory:");
    const root = store.createRootTask("Cost budget test");
    store.claimTask("w-1", 10_000);
    store.addTaskCost(root.id, 0.05);
    expect(store.getTotalCostUsd()).toBeCloseTo(0.05, 6);

    const wd = new TaskWatchdog(store, root.id, "w-1", {
      leaseMs: 10_000,
      taskTimeoutMs: 60_000,
      stallMs: 60_000,
      loopThreshold: 3,
      maxTotalTokens: 100_000,
      maxCostUsd: 0.05,
    });
    wd.start();
    await new Promise((r) => setTimeout(r, 2_200));
    expect(wd.signal.aborted).toBe(true);
    expect(wd.reason).toContain("cost budget");
    wd.stop();
    store.close();
  });

  test("parseSwarmCliArgs parses --max-cost-usd", () => {
    const parsed = parseSwarmCliArgs(["--provider", "openrouter", "--max-cost-usd", "0.25", "Research"]);
    expect(parsed.config.backend.provider).toBe("openrouter");
    expect(parsed.config.maxCostUsd).toBe(0.25);
  });
});
