import { describe, expect, test } from "bun:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { unlinkSync } from "node:fs";
import { compactAgentMessages } from "../../src/compaction.ts";
import { exportReplayFromDb, replayFixture } from "../../src/replay.ts";
import { BoardStore } from "../../src/store.ts";

describe("Fase D: Context Rot Compaction & Production Replays", () => {
  test("compactAgentMessages compacts old turns while preserving head, tail, and evidence_ids", () => {
    const msgs: AgentMessage[] = Array.from({ length: 30 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: i === 5 ? "Found ev-1234abcd in tool output" : `Message #${i}`,
      timestamp: i,
    })) as AgentMessage[];

    const compacted = compactAgentMessages(msgs, 24, 8);
    expect(compacted.length).toBe(10); // 1 head + 1 compact notice + 8 tail
    const notice = compacted[1] as { content: string };
    expect(notice.content).toContain("Compacted 21 earlier messages");
    expect(notice.content).toContain("ev-1234abcd");
    expect((compacted[9] as { content: string }).content).toBe("Message #29");
  });

  test("exportReplayFromDb redacts secrets and replayFixture verifies failure rejection", async () => {
    const dbPath = "/tmp/minimaldelm-replay-test.db";
    const outPath = "/tmp/minimaldelm-replay-test.json";
    try {
      const store = new BoardStore(dbPath);
      const root = store.createRootTask("Reproduce auth failure");
      store.claimTask("w-1", 10_000);
      store.recordEvidence(root.id, "w-1", "embedded_error", {}, "Failed with Bearer secret-tok-123 and sk-1234567890");
      store.markTaskStatus(root.id, "incomplete", 100, 0, "w-1");
      store.close();

      const fixture = exportReplayFromDb(dbPath, outPath);
      expect(fixture.tasks.length).toBe(1);
      expect(fixture.failureEvidence[0]?.content).not.toContain("secret-tok-123");
      expect(fixture.failureEvidence[0]?.content).not.toContain("sk-1234567890");
      expect(fixture.failureEvidence[0]?.content).toContain("[REDACTED]");

      const replayRes = await replayFixture(fixture);
      expect(replayRes.totalTasks).toBe(1);
      expect(replayRes.unfinishedTasks).toBe(1);
      expect(replayRes.rejectedFailureAdmits).toBe(1);
    } finally {
      try { unlinkSync(dbPath); } catch {}
      try { unlinkSync(`${dbPath}-wal`); } catch {}
      try { unlinkSync(`${dbPath}-shm`); } catch {}
      try { unlinkSync(outPath); } catch {}
    }
  });
});
