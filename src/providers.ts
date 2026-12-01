import { createProvider, lazyApi, type Api, type Model, type MutableModels } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";

export const LOCAL_MODEL_PRESETS = ["gemma4", "mimo-v2.6", "qwen3.5", "kimi-k3"] as const;

export interface OpenRouterKeyStatus {
  label: string | null;
  usageUsd: number | null;
  limitUsd: number | null;
  limitRemainingUsd: number | null;
}

function makeLocalChatModel(providerId: string, modelId: string, baseUrl: string): Model<"openai-completions"> {
  return {
    id: modelId,
    name: modelId,
    api: "openai-completions",
    provider: providerId,
    baseUrl,
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 128_000,
    maxTokens: 8_192,
  };
}

function buildLocalOpenAIProvider(id: string, name: string, baseUrl: string) {
  return createProvider<"openai-completions">({
    id,
    name,
    baseUrl,
    auth: {
      apiKey: {
        name: "Local server (keyless)",
        resolve: async () => ({
          auth: { apiKey: "local" },
          source: "local",
        }),
      },
    },
    models: LOCAL_MODEL_PRESETS.map((m) => makeLocalChatModel(id, m, baseUrl)),
    api: lazyApi(() => import("@earendil-works/pi-ai/api/openai-completions")),
  });
}

export function getOllamaBaseUrl(): string {
  return process.env.OLLAMA_BASE_URL ?? "http://127.0.0.1:11434/v1";
}

export function getLlamaCppBaseUrl(): string {
  return process.env.LLAMACPP_BASE_URL ?? "http://127.0.0.1:8080/v1";
}

/** Creates a Models registry with all built-in providers (incl. openrouter) plus local ollama & llamacpp. */
export function createSwarmModels(): MutableModels {
  const models = builtinModels();
  models.setProvider(buildLocalOpenAIProvider("ollama", "Ollama (Local)", getOllamaBaseUrl()));
  models.setProvider(buildLocalOpenAIProvider("llamacpp", "llama.cpp (Local)", getLlamaCppBaseUrl()));
  return models;
}

/** Looks up a model, or synthesizes a local openai-completions descriptor for custom Ollama/llama.cpp model IDs. */
export function resolveModelForRun(models: MutableModels, provider: string, modelId: string): Model<Api> | undefined {
  const existing = models.getModel(provider, modelId);
  if (existing) return existing;
  if (provider === "ollama") return makeLocalChatModel("ollama", modelId, getOllamaBaseUrl());
  if (provider === "llamacpp") return makeLocalChatModel("llamacpp", modelId, getLlamaCppBaseUrl());
  return undefined;
}

/** Fetches OpenRouter key usage/remaining budget via GET /api/v1/key without logging secrets. */
export async function fetchOpenRouterKeyStatus(apiKey: string): Promise<OpenRouterKeyStatus | null> {
  if (!apiKey) return null;
  try {
    const res = await fetch("https://openrouter.ai/api/v1/key", {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { label?: string; usage?: number; limit?: number | null; limit_remaining?: number | null };
    };
    if (!json.data) return null;
    return {
      label: json.data.label ?? null,
      usageUsd: typeof json.data.usage === "number" ? json.data.usage : null,
      limitUsd: typeof json.data.limit === "number" ? json.data.limit : null,
      limitRemainingUsd: typeof json.data.limit_remaining === "number" ? json.data.limit_remaining : null,
    };
  } catch {
    return null;
  }
}
