import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { generateDueReports } from "@/lib/projects/data";

import { isJiraConfigured } from "./config";
import { errorMessage, logSync } from "./logger";
import { processDueJobs, reconcileProject } from "./sync";

const LOCK_NAME = "jira-sync";
const LOG_RETENTION_DAYS = 30;
const WEBHOOK_EVENT_RETENTION_DAYS = 14;

/**
 * Takes a cross-instance lease. Returns false when another server instance is
 * already running the scheduled sync.
 */
async function acquireLease(): Promise<boolean> {
  // SQL-side UTC clock: independent of the DB session timezone and app clock
  const affected = await prisma.$executeRaw`
    INSERT INTO "SchedulerLock" ("name", "lockedUntil")
    VALUES (${LOCK_NAME}, (NOW() AT TIME ZONE 'UTC') + INTERVAL '4 minutes')
    ON CONFLICT ("name") DO UPDATE
      SET "lockedUntil" = EXCLUDED."lockedUntil"
      WHERE "SchedulerLock"."lockedUntil" IS NULL
         OR "SchedulerLock"."lockedUntil" < (NOW() AT TIME ZONE 'UTC')
  `;
  return affected === 1;
}

export interface ScheduledRunResult {
  ran: boolean;
  reason?: string;
  jobs?: Awaited<ReturnType<typeof processDueJobs>>;
  reconciled?: Array<{ projectId: string; summary: unknown; error?: string }>;
  reportsCreated?: number;
  durationMs?: number;
}

/**
 * One scheduler tick:
 *  1. push queued/retrying task changes to Jira
 *  2. reconcile every linked project (catches missed webhooks)
 *  3. create due daily/weekly reports
 *  4. prune old logs
 */
export async function runScheduledSync(trigger: string): Promise<ScheduledRunResult> {
  const started = new Date();
  if (!(await acquireLease())) {
    return { ran: false, reason: "Another instance holds the scheduler lease" };
  }

  const result: ScheduledRunResult = { ran: true, reconciled: [] };

  try {
    if (isJiraConfigured()) {
      result.jobs = await processDueJobs({ limit: 50 });

      const projects = await prisma.project.findMany({
        where: { jiraProjectKey: { not: null }, status: { not: "CLOSED" } },
        select: { id: true },
      });
      for (const project of projects) {
        try {
          const summary = await reconcileProject(project.id);
          result.reconciled!.push({ projectId: project.id, summary });
        } catch (error) {
          result.reconciled!.push({
            projectId: project.id,
            summary: null,
            error: errorMessage(error),
          });
        }
      }
    }

    result.reportsCreated = await generateDueReports(started);

    const day = 24 * 60 * 60_000;
    await prisma.jiraSyncLog.deleteMany({
      where: { createdAt: { lt: new Date(started.getTime() - LOG_RETENTION_DAYS * day) } },
    });
    await prisma.jiraWebhookEvent.deleteMany({
      where: {
        receivedAt: { lt: new Date(started.getTime() - WEBHOOK_EVENT_RETENTION_DAYS * day) },
      },
    });
  } catch (error) {
    await logSync({
      direction: "SYSTEM",
      action: "scheduler.run",
      level: "ERROR",
      message: `Scheduled sync (${trigger}) failed: ${errorMessage(error)}`,
    });
    throw error;
  } finally {
    result.durationMs = Date.now() - started.getTime();
    await prisma.schedulerLock.update({
      where: { name: LOCK_NAME },
      data: {
        lockedUntil: null,
        lastRunAt: started,
        lastResult: JSON.parse(JSON.stringify({ trigger, ...result })) as Prisma.InputJsonValue,
      },
    });
  }

  return result;
}

export async function getSchedulerStatus() {
  return prisma.schedulerLock.findUnique({ where: { name: LOCK_NAME } });
}
