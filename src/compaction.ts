import type { AgentMessage } from "@earendil-works/pi-agent-core";

function extractText(msg: AgentMessage): string {
  const m = msg as { content?: unknown };
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content
      .map((part: { type?: string; text?: string }) => (part?.type === "text" ? (part.text ?? "") : ""))
      .join(" ");
  }
  return "";
}

/**
 * Mitigates intra-turn context rot by compacting older middle messages when a worker's
 * transcript exceeds `threshold`, while preserving the initial prompt, cited evidence_ids,
 * and the most recent `keepTail` messages.
 */
export function compactAgentMessages(
  messages: AgentMessage[],
  threshold = 24,
  keepTail = 8,
): AgentMessage[] {
  if (messages.length <= threshold) return messages;

  const head = messages.slice(0, 1);
  const splitIdx = Math.max(1, messages.length - keepTail);
  const middle = messages.slice(1, splitIdx);
  const tail = messages.slice(splitIdx);

  const evidenceIds = new Set<string>();
  const summaryLines: string[] = [];

  for (const m of middle) {
    const txt = extractText(m).trim();
    const matches = txt.match(/ev-[a-f0-9]{8}/gi);
    if (matches) {
      for (const id of matches) evidenceIds.add(id);
    }
    if (txt) {
      summaryLines.push(`- [${(m as { role?: string }).role ?? "msg"}] ${txt.slice(0, 140)}`);
    }
  }

  const compactNotice: AgentMessage = {
    role: "user",
    content: [
      `[Compacted ${middle.length} earlier messages to prevent context rot]`,
      evidenceIds.size > 0 ? `Cited evidence_ids: ${Array.from(evidenceIds).join(", ")}` : null,
      summaryLines.slice(0, 12).join("\n"),
    ]
      .filter(Boolean)
      .join("\n"),
    timestamp: Date.now(),
  };

  return [...head, compactNotice, ...tail];
}
