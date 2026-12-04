import "server-only";

import type {
  JiraLogLevel,
  JiraSyncDirection,
  Prisma,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

export interface SyncLogEntry {
  orgId?: string | null;
  projectId?: string | null;
  taskId?: string | null;
  jiraIssueKey?: string | null;
  direction: JiraSyncDirection;
  action: string;
  level?: JiraLogLevel;
  message: string;
  details?: Prisma.InputJsonValue;
  durationMs?: number;
}

/**
 * Writes an integration log entry. Logging must never break a sync, so
 * failures are reported to the console only. Never pass credentials here.
 */
export async function logSync(entry: SyncLogEntry): Promise<void> {
  try {
    await prisma.jiraSyncLog.create({
      data: {
        orgId: entry.orgId ?? null,
        projectId: entry.projectId ?? null,
        taskId: entry.taskId ?? null,
        jiraIssueKey: entry.jiraIssueKey ?? null,
        direction: entry.direction,
        action: entry.action,
        level: entry.level ?? "INFO",
        message: entry.message.slice(0, 2000),
        details: entry.details,
        durationMs: entry.durationMs,
      },
    });
  } catch (error) {
    console.error("[jira] failed to write sync log", error);
  }
  if (entry.level === "ERROR") {
    console.error(`[jira] ${entry.action}: ${entry.message}`);
  }
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
