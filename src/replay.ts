import { writeFileSync } from "node:fs";
import { AdmissionGate } from "./admission.ts";
import { BoardStore } from "./store.ts";
import type { Evidence, Gist, Task } from "./types.ts";

export interface ReplayFixture {
  version: 1;
  exportedAt: string;
  tasks: Task[];
  gists: Gist[];
  failureEvidence: Evidence[];
}

export function redactSecrets(text: string): string {
  return text
    .replace(/(Bearer\s+|Basic\s+)[A-Za-z0-9._+/=-]+/gi, "$1[REDACTED]")
    .replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{10,}|github_pat_[A-Za-z0-9_]{10,}|AIza[A-Za-z0-9_-]{16,}|AKIA[A-Z0-9]{12,}|xox[baprs]-[A-Za-z0-9-]{10,})/g, "[REDACTED_KEY]")
    .replace(/(https?:\/\/[^:/\s]+:)[^@\s]+(@)/gi, "$1[REDACTED]$2")
    .replace(/((?:api[_-]?key|token|secret|password)\s*[=:]\s*["']?)[^\s"',;]+/gi, "$1[REDACTED]");
}

export function exportReplayFromDb(dbPath: string, outPath: string): ReplayFixture {
  const store = new BoardStore(dbPath);
  try {
    const fixture: ReplayFixture = {
      version: 1,
      exportedAt: new Date().toISOString(),
      tasks: store.getAllTasks().map((t) => ({
        ...t,
        goal: redactSecrets(t.goal),
        criteria: t.criteria ? redactSecrets(t.criteria) : null,
      })),
      gists: store.getAllVerifiedGists().map((g) => ({
        ...g,
        summary: redactSecrets(g.summary),
      })),
      failureEvidence: store.getFailureEvidence(50).map((ev) => ({
        ...ev,
        content: redactSecrets(ev.content),
      })),
    };
    writeFileSync(outPath, JSON.stringify(fixture, null, 2));
    return fixture;
  } finally {
    store.close();
  }
}

export async function replayFixture(fixture: ReplayFixture): Promise<{
  totalTasks: number;
  unfinishedTasks: number;
  rejectedFailureAdmits: number;
}> {
  const store = new BoardStore(":memory:");
  const gate = new AdmissionGate(store, { verifySemantic: false });

  try {
    let rejectedFailureAdmits = 0;

    for (const t of fixture.tasks) {
      store.db
        .query(
          `INSERT INTO tasks (id, parent_id, goal, criteria, status, weight, depends_on, attempts, max_attempts, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          t.id,
          t.parent_id,
          t.goal,
          t.criteria,
          t.status,
          t.weight,
          JSON.stringify(t.depends_on),
          t.attempts,
          t.max_attempts,
          t.created_at,
          t.updated_at,
        );
    }

    for (const ev of fixture.failureEvidence) {
      const inserted = store.recordEvidence(ev.task_id, ev.worker_id, ev.tool_name, {}, ev.content);
      const res = await gate.evaluate({
        taskId: ev.task_id,
        workerId: ev.worker_id,
        baseSeq: 0,
        summary: "Replay attempt using failure evidence",
        evidenceIds: [inserted.id],
        markDone: true,
      });
      if (!res.admitted) rejectedFailureAdmits += 1;
    }

    return {
      totalTasks: fixture.tasks.length,
      unfinishedTasks: fixture.tasks.filter((t) => t.status !== "done").length,
      rejectedFailureAdmits,
    };
  } finally {
    store.close();
  }
}
