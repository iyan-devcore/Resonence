import "server-only";

import {
  Prisma,
  type Employee,
  type JiraSyncJobOperation,
  type Project,
  type Task,
} from "@/generated/prisma/client";
import { prisma } from "@/lib/db";

import { JiraApiError } from "./client";
import { isJiraConfigured } from "./config";
import { errorMessage, logSync } from "./logger";
import {
  BLOCKED_LABEL,
  SYNCABLE_FIELDS,
  idempotencyLabel,
  isSyncableField,
  jiraIssueToTaskFields,
  mapJiraStatusToTask,
  mapTaskPriorityToJira,
  parseJiraDate,
  pickTransition,
  resolveIssueType,
  taskStatusCategory,
  textToAdf,
  toJiraDueDate,
  type SyncableField,
} from "./mappers";
import * as jira from "./service";
import { decideInbound, jobRetryDelayMs } from "./sync-policy";
import type { JiraIssue, JiraStatus, JiraUser } from "./types";

type TaskWithRelations = Task & { project: Project; assignee: Employee | null };

/** A non-retryable sync problem (bad config, missing workflow transition...). */
export class SyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SyncError";
  }
}

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002"
  );
}

const OPTIONAL_JIRA_FIELDS = ["priority", "duedate", "assignee", "description"];

// ===========================================================================
// Local changes -> outbox
// ===========================================================================

/**
 * Queues a push to Jira. At most one PENDING job exists per task (enforced by
 * the unique `dedupeKey`); a second request is coalesced into the first,
 * which pushes the task's state as it is when the job runs.
 */
export async function enqueueSync(
  task: Pick<Task, "id" | "orgId" | "jiraIssueId">,
  operation?: JiraSyncJobOperation,
): Promise<string | null> {
  try {
    const job = await prisma.jiraSyncJob.create({
      data: {
        orgId: task.orgId,
        taskId: task.id,
        operation: operation ?? (task.jiraIssueId ? "UPDATE" : "CREATE"),
        dedupeKey: task.id,
        nextRunAt: new Date(),
      },
    });
    return job.id;
  } catch (error) {
    if (isUniqueViolation(error)) return null; // already queued
    throw error;
  }
}

/**
 * Call (and await) after a task was created/edited in the app: durably queues
 * the change. Returns true when there is something to push.
 */
export async function queueTaskSync(taskId: string): Promise<boolean> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    include: { project: true },
  });
  if (!task || !task.project.jiraProjectKey || task.syncStatus === "DETACHED") return false;
  await enqueueSync(task);
  return true;
}

/**
 * Pushes a task's queued job right away (run after the response is sent).
 * Failures stay queued and are retried by the scheduler.
 */
export async function pushTaskNow(taskId: string): Promise<void> {
  if (!isJiraConfigured()) return;
  try {
    await processDueJobs({ taskId, limit: 1 });
  } catch (error) {
    console.error("[jira] immediate push failed; job stays queued", error);
  }
}

// ===========================================================================
// Outbox processing
// ===========================================================================

interface ClaimedJob {
  id: string;
  orgId: string;
  taskId: string;
  operation: JiraSyncJobOperation;
  attempts: number;
  maxAttempts: number;
}

/**
 * Atomically claims due jobs (FOR UPDATE SKIP LOCKED) so several server
 * instances never process the same job. Jobs stuck in PROCESSING past their
 * lease (e.g. a crashed instance) are reclaimed.
 */
async function claimJobs(
  limit: number,
  { taskId, orgId }: { taskId?: string; orgId?: string },
): Promise<ClaimedJob[]> {
  const taskFilter = Prisma.sql`${taskId ? Prisma.sql`AND "taskId" = ${taskId}` : Prisma.empty} ${
    orgId ? Prisma.sql`AND "orgId" = ${orgId}` : Prisma.empty
  }`;
  return prisma.$queryRaw<ClaimedJob[]>`
    UPDATE "JiraSyncJob"
    SET "status" = 'PROCESSING',
        "lockedUntil" = (NOW() AT TIME ZONE 'UTC') + INTERVAL '2 minutes',
        "dedupeKey" = NULL,
        "attempts" = "attempts" + 1,
        "updatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE "id" IN (
      SELECT "id" FROM "JiraSyncJob"
      WHERE (
        ("status" = 'PENDING' AND "nextRunAt" <= (NOW() AT TIME ZONE 'UTC'))
        OR ("status" = 'PROCESSING' AND "lockedUntil" < (NOW() AT TIME ZONE 'UTC'))
      ) ${taskFilter}
      ORDER BY "nextRunAt" ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING "id", "orgId", "taskId", "operation", "attempts", "maxAttempts"
  `;
}

export interface JobRunSummary {
  processed: number;
  succeeded: number;
  retried: number;
  failed: number;
}

export async function processDueJobs({
  limit = 25,
  taskId,
  orgId,
}: { limit?: number; taskId?: string; orgId?: string } = {}): Promise<JobRunSummary> {
  const summary: JobRunSummary = { processed: 0, succeeded: 0, retried: 0, failed: 0 };
  if (!isJiraConfigured()) return summary;

  const jobs = await claimJobs(limit, { taskId, orgId });
  for (const job of jobs) {
    summary.processed += 1;
    const outcome = await processJob(job);
    summary[outcome] += 1;
  }
  return summary;
}

async function processJob(job: ClaimedJob): Promise<"succeeded" | "retried" | "failed"> {
  const started = Date.now();
  const task = await prisma.task.findUnique({
    where: { id: job.taskId },
    include: { project: true, assignee: true },
  });

  const finish = (status: "SUCCEEDED" | "CANCELLED", lastError?: string) =>
    prisma.jiraSyncJob.update({
      where: { id: job.id },
      data: { status, lockedUntil: null, lastError: lastError ?? null },
    });

  if (!task || !task.project.jiraProjectKey || task.syncStatus === "DETACHED") {
    await finish("CANCELLED", "Task missing, project not linked, or issue deleted in Jira");
    return "succeeded";
  }

  try {
    if (task.jiraIssueId) await pushUpdate(task);
    else await pushCreate(task);

    await finish("SUCCEEDED");
    await logSync({
      orgId: task.orgId,
      projectId: task.projectId,
      taskId: task.id,
      jiraIssueKey: (await prisma.task.findUnique({ where: { id: task.id } }))?.jiraIssueKey,
      direction: "OUTBOUND",
      action: task.jiraIssueId ? "issue.update" : "issue.create",
      message: `Pushed "${task.title}" to Jira`,
      durationMs: Date.now() - started,
      details: { attempt: job.attempts },
    });
    return "succeeded";
  } catch (error) {
    const message = errorMessage(error);
    const notFound = error instanceof JiraApiError && error.status === 404 && !!task.jiraIssueId;
    const retryable =
      !notFound && error instanceof JiraApiError
        ? error.retryable
        : !(error instanceof SyncError) && !notFound;
    const willRetry = retryable && job.attempts < job.maxAttempts;

    if (notFound) {
      await prisma.task.update({
        where: { id: task.id },
        data: { syncStatus: "DETACHED", syncError: "Issue no longer exists in Jira" },
      });
      await finish("CANCELLED", message);
    } else if (willRetry) {
      const nextRunAt = new Date(Date.now() + jobRetryDelayMs(job.attempts));
      try {
        await prisma.jiraSyncJob.update({
          where: { id: job.id },
          data: {
            status: "PENDING",
            nextRunAt,
            lockedUntil: null,
            lastError: message,
            dedupeKey: task.id,
          },
        });
      } catch (updateError) {
        // A newer job for this task was queued meanwhile; it supersedes this one
        if (!isUniqueViolation(updateError)) throw updateError;
        await finish("CANCELLED", "Superseded by a newer job");
      }
      await prisma.task.update({
        where: { id: task.id },
        data: { syncStatus: "PENDING", syncError: `Retrying: ${message}` },
      });
    } else {
      await prisma.jiraSyncJob.update({
        where: { id: job.id },
        data: { status: "FAILED", lockedUntil: null, lastError: message },
      });
      await prisma.task.update({
        where: { id: task.id },
        data: { syncStatus: "FAILED", syncError: message },
      });
    }

    await logSync({
      orgId: task.orgId,
      projectId: task.projectId,
      taskId: task.id,
      jiraIssueKey: task.jiraIssueKey,
      direction: "OUTBOUND",
      action: task.jiraIssueId ? "issue.update" : "issue.create",
      level: willRetry ? "WARN" : "ERROR",
      message: notFound
        ? `Issue ${task.jiraIssueKey} was deleted in Jira; task detached`
        : willRetry
          ? `Attempt ${job.attempts} failed, will retry: ${message}`
          : `Giving up after ${job.attempts} attempt(s): ${message}`,
      durationMs: Date.now() - started,
    });

    return willRetry ? "retried" : notFound ? "succeeded" : "failed";
  }
}

/** Re-queues a FAILED job (manual retry from the UI). */
export async function retryFailedJob(jobId: string, orgId: string): Promise<void> {
  const job = await prisma.jiraSyncJob.findFirst({ where: { id: jobId, orgId } });
  if (!job || job.status !== "FAILED") return;
  try {
    await prisma.jiraSyncJob.update({
      where: { id: job.id },
      data: {
        status: "PENDING",
        attempts: 0,
        nextRunAt: new Date(),
        dedupeKey: job.taskId,
        lastError: null,
      },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    await prisma.jiraSyncJob.update({
      where: { id: job.id },
      data: { status: "CANCELLED", lastError: "Superseded by a newer job" },
    });
  }
  await prisma.task.update({
    where: { id: job.taskId },
    data: { syncStatus: "PENDING", syncError: null },
  });
  await processDueJobs({ taskId: job.taskId, limit: 1 });
}

// ===========================================================================
// Outbound: app -> Jira
// ===========================================================================

async function resolveAccountId(
  employee: Employee | null,
  projectKey: string,
): Promise<string | null> {
  if (!employee) return null;
  if (employee.jiraAccountId) return employee.jiraAccountId;
  if (!employee.email) return null;

  const users = await jira.findAssignableUsers(projectKey, employee.email);
  const match =
    users.find((u) => u.emailAddress?.toLowerCase() === employee.email!.toLowerCase()) ??
    (users.length === 1 ? users[0] : undefined);
  if (!match) return null;

  try {
    await prisma.employee.update({
      where: { id: employee.id },
      data: { jiraAccountId: match.accountId },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
  }
  return match.accountId;
}

/**
 * Runs a create/update, and if Jira rejects optional fields that are not on
 * the project's screens (common in team-managed projects), retries once
 * without them.
 */
async function withFieldFallback<T>(
  fields: Record<string, unknown>,
  run: (fields: Record<string, unknown>) => Promise<T>,
  ctx: { task: Task; action: string },
): Promise<T> {
  try {
    return await run(fields);
  } catch (error) {
    if (!(error instanceof JiraApiError) || error.status !== 400) throw error;
    const rejected = Object.keys(error.fieldErrors).filter(
      (f) => OPTIONAL_JIRA_FIELDS.includes(f) && f in fields,
    );
    if (rejected.length === 0) throw error;

    const reduced = { ...fields };
    for (const f of rejected) delete reduced[f];
    await logSync({
      orgId: ctx.task.orgId,
      projectId: ctx.task.projectId,
      taskId: ctx.task.id,
      jiraIssueKey: ctx.task.jiraIssueKey,
      direction: "OUTBOUND",
      action: ctx.action,
      level: "WARN",
      message: `Jira rejected field(s) ${rejected.join(", ")}; retried without them. Add them to the issue screen in Jira to sync these values.`,
      details: { fieldErrors: error.fieldErrors },
    });
    return run(reduced);
  }
}

async function applyStatus(
  issueKey: string,
  target: Task["status"],
  current: JiraStatus | undefined,
): Promise<void> {
  if (mapJiraStatusToTask(current, []) === target) return;

  const transitions = await jira.getTransitions(issueKey);
  const transition = pickTransition(transitions, target);

  if (!transition) {
    if (current?.statusCategory?.key === taskStatusCategory(target)) return;
    throw new SyncError(
      `No workflow transition from "${current?.name ?? "unknown"}" leads to a ${target} status in Jira`,
    );
  }
  if (transition.to.name === current?.name) return;
  await jira.transitionIssue(issueKey, transition.id);
}

async function buildFieldPayload(
  task: TaskWithRelations,
  fieldsToPush: readonly SyncableField[],
  projectKey: string,
): Promise<{ fields: Record<string, unknown>; update: Record<string, unknown[]> }> {
  const fields: Record<string, unknown> = {};
  const update: Record<string, unknown[]> = {};

  for (const field of fieldsToPush) {
    switch (field) {
      case "title":
        fields.summary = task.title;
        break;
      case "description":
        fields.description = textToAdf(task.description);
        break;
      case "priority":
        fields.priority = { name: mapTaskPriorityToJira(task.priority) };
        break;
      case "dueDate":
        fields.duedate = toJiraDueDate(task.dueDate);
        break;
      case "assigneeId": {
        if (!task.assignee) {
          fields.assignee = null;
          break;
        }
        const accountId = await resolveAccountId(task.assignee, projectKey);
        if (accountId) fields.assignee = { accountId };
        else {
          await logSync({
            orgId: task.orgId,
            projectId: task.projectId,
            taskId: task.id,
            jiraIssueKey: task.jiraIssueKey,
            direction: "OUTBOUND",
            action: "assignee.resolve",
            level: "WARN",
            message: `${task.assignee.name} is not linked to a Jira account; assignee not synced. Link them on the Team tab.`,
          });
        }
        break;
      }
      case "status":
        update.labels = [
          task.status === "BLOCKED" ? { add: BLOCKED_LABEL } : { remove: BLOCKED_LABEL },
        ];
        break;
    }
  }

  return { fields, update };
}

async function pushCreate(task: TaskWithRelations): Promise<void> {
  const projectKey = task.project.jiraProjectKey!;
  const label = idempotencyLabel(task.id);

  // Idempotency: a previous attempt may have created the issue and crashed
  // before saving its key. Find it by our label instead of creating another.
  const existing = await jira.searchIssues(
    `project = "${projectKey}" AND labels = "${label}"`,
    { maxResults: 1 },
  );
  let issue: JiraIssue | undefined = existing.issues?.[0];

  if (issue) {
    await prisma.task.update({
      where: { id: task.id },
      data: { jiraIssueId: issue.id, jiraIssueKey: issue.key },
    });
    await logSync({
      orgId: task.orgId,
      projectId: task.projectId,
      taskId: task.id,
      jiraIssueKey: issue.key,
      direction: "OUTBOUND",
      action: "issue.create",
      level: "WARN",
      message: `Found ${issue.key} from an earlier interrupted attempt; linked it instead of creating a duplicate`,
    });
    // Local state is authoritative for an issue we created: push everything
    const { fields, update } = await buildFieldPayload(task, SYNCABLE_FIELDS, projectKey);
    await withFieldFallback(fields, (f) => jira.updateIssue(issue!.key, f, update), {
      task,
      action: "issue.update",
    });
  } else {
    const project = await jira.getProject(projectKey);
    const issueType = resolveIssueType(project.issueTypes ?? [], task.type);
    if (!issueType) throw new SyncError(`Project ${projectKey} has no usable issue type`);

    const allowed = await jira.getCreateFieldIds(projectKey, issueType.id);
    const { fields: optional } = await buildFieldPayload(
      task,
      SYNCABLE_FIELDS.filter((f) => f !== "title" && f !== "status"),
      projectKey,
    );

    const fields: Record<string, unknown> = {
      project: { key: projectKey },
      issuetype: { id: issueType.id },
      summary: task.title,
      labels: task.status === "BLOCKED" ? [label, BLOCKED_LABEL] : [label],
    };
    for (const [key, value] of Object.entries(optional)) {
      // Only send fields the create screen accepts (and skip empty values)
      if (value !== null && (allowed.size === 0 || allowed.has(key))) fields[key] = value;
    }

    const created = await withFieldFallback(fields, (f) => jira.createIssue(f), {
      task,
      action: "issue.create",
    });

    // Save the link immediately so a later failure cannot cause a duplicate
    await prisma.task.update({
      where: { id: task.id },
      data: { jiraIssueId: created.id, jiraIssueKey: created.key },
    });
    issue = await jira.getIssue(created.key);
  }

  // New issues start in the workflow's initial status
  await applyStatus(issue.key, task.status, issue.fields.status);

  await markSynced(task.id, task.syncVersion, await jira.getIssue(issue.key));
}

async function pushUpdate(task: TaskWithRelations): Promise<void> {
  const issueKey = task.jiraIssueKey ?? task.jiraIssueId!;
  const remote = await jira.getIssue(issueKey);
  const decision = decideInbound(parseJiraDate(remote.fields.updated), task);

  if (decision.action !== "skip") {
    // Jira changed since we last saw it. applyInboundIssue merges per field:
    // newer Jira values win, newer local edits are kept for the push below.
    await applyInboundIssue(remote, "outbound-precheck");
  }

  const fresh = await prisma.task.findUnique({
    where: { id: task.id },
    include: { project: true, assignee: true },
  });
  if (!fresh) return;

  const fieldsToPush = fresh.dirtyFields.filter(isSyncableField);
  if (fieldsToPush.length === 0) {
    await markSynced(fresh.id, fresh.syncVersion, remote);
    return;
  }

  const projectKey = fresh.project.jiraProjectKey!;
  const { fields, update } = await buildFieldPayload(fresh, fieldsToPush, projectKey);

  if (Object.keys(fields).length > 0 || Object.keys(update).length > 0) {
    await withFieldFallback(fields, (f) => jira.updateIssue(issueKey, f, update), {
      task: fresh,
      action: "issue.update",
    });
  }
  if (fieldsToPush.includes("status")) {
    await applyStatus(issueKey, fresh.status, remote.fields.status);
  }

  await markSynced(fresh.id, fresh.syncVersion, await jira.getIssue(issueKey));
}

/**
 * Records that the task and issue agree. Dirty fields are cleared only if no
 * newer local edit happened while we were pushing (optimistic concurrency on
 * syncVersion); otherwise the newer edit's job will push again.
 */
async function markSynced(taskId: string, pushedVersion: number, issue: JiraIssue) {
  const common = {
    jiraIssueId: issue.id,
    jiraIssueKey: issue.key,
    jiraStatusName: issue.fields.status?.name ?? null,
    jiraUpdatedAt: parseJiraDate(issue.fields.updated),
    lastSyncedAt: new Date(),
  };

  const res = await prisma.task.updateMany({
    where: { id: taskId, syncVersion: pushedVersion },
    data: { ...common, dirtyFields: [], syncStatus: "SYNCED", syncError: null },
  });
  if (res.count === 0) {
    await prisma.task.update({ where: { id: taskId }, data: common });
  }
}

// ===========================================================================
// Inbound: Jira -> app
// ===========================================================================

async function resolveEmployeeId(
  orgId: string,
  user: JiraUser | null | undefined,
): Promise<string | null> {
  if (!user?.accountId) return null;

  const byAccount = await prisma.employee.findUnique({
    where: { orgId_jiraAccountId: { orgId, jiraAccountId: user.accountId } },
  });
  if (byAccount) return byAccount.id;

  const email = user.emailAddress?.toLowerCase();
  if (email) {
    const byEmail = await prisma.employee.findUnique({
      where: { orgId_email: { orgId, email } },
    });
    if (byEmail) {
      await prisma.employee.update({
        where: { id: byEmail.id },
        data: { jiraAccountId: user.accountId },
      });
      return byEmail.id;
    }
  }

  try {
    const created = await prisma.employee.create({
      data: {
        orgId,
        name: user.displayName ?? "Jira user",
        email: email ?? null,
        jiraAccountId: user.accountId,
      },
    });
    return created.id;
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const again = await prisma.employee.findUnique({
      where: { orgId_jiraAccountId: { orgId, jiraAccountId: user.accountId } },
    });
    return again?.id ?? null;
  }
}

export type InboundResult = "created" | "updated" | "skipped" | "ignored";

/**
 * Applies a Jira issue to the local task (creating it if needed).
 * Never overwrites newer local edits with older Jira data (see sync-policy).
 */
export async function applyInboundIssue(
  issue: JiraIssue,
  source: "webhook" | "reconcile" | "outbound-precheck",
): Promise<InboundResult> {
  const projectKey = issue.fields.project?.key;
  if (!projectKey) return "ignored";

  const project = await prisma.project.findUnique({ where: { jiraProjectKey: projectKey } });
  if (!project) return "ignored";

  const inbound = jiraIssueToTaskFields(issue);
  const assigneeId = await resolveEmployeeId(project.orgId, issue.fields.assignee);
  const now = new Date();

  for (let attempt = 0; attempt < 3; attempt += 1) {
    let task = await prisma.task.findUnique({ where: { jiraIssueId: issue.id } });

    if (!task) {
      // Created by us, but the link was never saved? Match via our label.
      const label = issue.fields.labels?.find((l) => l.startsWith("resonance-"));
      if (label) {
        task = await prisma.task.findFirst({
          where: { id: label.slice("resonance-".length), projectId: project.id, jiraIssueId: null },
        });
        if (task) {
          task = await prisma.task.update({
            where: { id: task.id },
            data: { jiraIssueId: issue.id, jiraIssueKey: issue.key },
          });
        }
      }
    }

    if (!task) {
      try {
        await prisma.task.create({
          data: {
            orgId: project.orgId,
            projectId: project.id,
            title: inbound.title,
            description: inbound.description,
            status: inbound.status,
            priority: inbound.priority,
            type: inbound.type,
            assigneeId,
            dueDate: inbound.dueDate,
            completedAt: inbound.completedAt,
            startedAt: inbound.status === "TODO" ? null : (inbound.createdAt ?? now),
            jiraIssueId: issue.id,
            jiraIssueKey: issue.key,
            jiraStatusName: inbound.jiraStatusName,
            jiraUpdatedAt: inbound.jiraUpdatedAt,
            lastSyncedAt: now,
            localUpdatedAt: inbound.createdAt ?? now,
            syncStatus: "SYNCED",
            createdAt: inbound.createdAt ?? now,
          },
        });
        await logSync({
          orgId: project.orgId,
          projectId: project.id,
          jiraIssueKey: issue.key,
          direction: "INBOUND",
          action: "task.import",
          message: `Imported ${issue.key} "${inbound.title}" from Jira (${source})`,
        });
        return "created";
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        continue; // created concurrently (webhook + reconcile) - retry as update
      }
    }

    const decision = decideInbound(inbound.jiraUpdatedAt, task);
    if (decision.action === "skip") return "skipped";

    const keep = new Set(decision.action === "apply_non_dirty" ? decision.keptLocalFields : []);
    const data: Prisma.TaskUncheckedUpdateManyInput = {
      type: inbound.type,
      jiraIssueKey: issue.key,
      jiraStatusName: inbound.jiraStatusName,
      jiraUpdatedAt: inbound.jiraUpdatedAt,
      lastSyncedAt: now,
    };

    if (!keep.has("title")) data.title = inbound.title;
    if (!keep.has("description")) data.description = inbound.description;
    if (!keep.has("priority")) data.priority = inbound.priority;
    if (!keep.has("dueDate")) data.dueDate = inbound.dueDate;
    if (!keep.has("assigneeId")) data.assigneeId = assigneeId;
    if (!keep.has("status")) {
      data.status = inbound.status;
      data.completedAt =
        inbound.status === "DONE"
          ? (task.status === "DONE" && task.completedAt ? task.completedAt : (inbound.completedAt ?? now))
          : null;
      if (inbound.status !== "TODO" && !task.startedAt) data.startedAt = now;
    }

    if (decision.action === "apply_all") {
      data.dirtyFields = [];
      data.syncStatus = "SYNCED";
      data.syncError = null;
    }
    // apply_non_dirty: keep the current syncStatus; the queued (or failed) push owns it

    // Optimistic concurrency: abort if a user edited the task meanwhile
    const res = await prisma.task.updateMany({
      where: { id: task.id, syncVersion: task.syncVersion },
      data,
    });
    if (res.count === 0) continue;

    if (decision.action === "apply_all" && decision.discardedLocalFields.length > 0) {
      // Jira's change is newer than the unpushed local edit: drop the push
      await prisma.jiraSyncJob.updateMany({
        where: { taskId: task.id, status: "PENDING" },
        data: { status: "CANCELLED", dedupeKey: null, lastError: "Superseded by newer Jira change" },
      });
    }

    const conflict =
      decision.action === "apply_all"
        ? decision.discardedLocalFields
        : decision.keptLocalFields;
    await logSync({
      orgId: project.orgId,
      projectId: project.id,
      taskId: task.id,
      jiraIssueKey: issue.key,
      direction: "INBOUND",
      action: "task.update",
      level: conflict.length > 0 ? "WARN" : "INFO",
      message:
        conflict.length === 0
          ? `Applied Jira changes to ${issue.key} (${source})`
          : decision.action === "apply_all"
            ? `Conflict on ${issue.key}: Jira change is newer; local edits to ${conflict.join(", ")} were replaced`
            : `Conflict on ${issue.key}: kept newer local edits to ${conflict.join(", ")}; applied other Jira changes`,
    });
    return "updated";
  }

  throw new Error(`Could not apply ${issue.key}: concurrent local edits kept changing the task`);
}

// ===========================================================================
// Reconciliation (fallback for missed webhooks)
// ===========================================================================

export interface ReconcileSummary {
  projectKey: string;
  full: boolean;
  fetched: number;
  created: number;
  updated: number;
  skipped: number;
  detached: number;
  queued: number;
}

const FULL_RECONCILE_EVERY_MS = 24 * 60 * 60_000;

export async function reconcileProject(
  projectId: string,
  { full = false }: { full?: boolean } = {},
): Promise<ReconcileSummary | null> {
  const project = await prisma.project.findUnique({ where: { id: projectId } });
  if (!project?.jiraProjectKey || !isJiraConfigured()) return null;

  const started = new Date();
  const key = project.jiraProjectKey;
  const doFull =
    full ||
    !project.jiraLastReconciledAt ||
    !project.jiraLastFullReconcileAt ||
    started.getTime() - project.jiraLastFullReconcileAt.getTime() > FULL_RECONCILE_EVERY_MS;

  // Relative JQL dates avoid the Jira user's-timezone pitfall of absolute ones
  let jql = `project = "${key}"`;
  if (!doFull) {
    const minutes =
      Math.ceil((started.getTime() - project.jiraLastReconciledAt!.getTime()) / 60_000) + 10;
    jql += ` AND updated >= -${minutes}m`;
  }
  jql += " ORDER BY updated ASC";

  const summary: ReconcileSummary = {
    projectKey: key,
    full: doFull,
    fetched: 0,
    created: 0,
    updated: 0,
    skipped: 0,
    detached: 0,
    queued: 0,
  };
  const seen = new Set<string>();

  for await (const issue of jira.searchAllIssues(jql)) {
    summary.fetched += 1;
    seen.add(issue.id);
    try {
      const result = await applyInboundIssue(issue, "reconcile");
      if (result !== "ignored") summary[result] += 1;
    } catch (error) {
      await logSync({
        orgId: project.orgId,
        projectId: project.id,
        jiraIssueKey: issue.key,
        direction: "INBOUND",
        action: "reconcile.issue",
        level: "ERROR",
        message: errorMessage(error),
      });
    }
  }

  if (doFull) {
    summary.detached = await detachMissingIssues(project, seen);
    summary.queued = await queueUnsyncedTasks(project.id);
  }

  await prisma.project.update({
    where: { id: project.id },
    data: {
      jiraLastReconciledAt: started,
      ...(doFull ? { jiraLastFullReconcileAt: started } : {}),
    },
  });

  await logSync({
    orgId: project.orgId,
    projectId: project.id,
    direction: "INBOUND",
    action: doFull ? "reconcile.full" : "reconcile.incremental",
    message: `Reconciled ${key}: ${summary.fetched} fetched, ${summary.created} imported, ${summary.updated} updated, ${summary.skipped} unchanged, ${summary.detached} detached, ${summary.queued} queued`,
    durationMs: Date.now() - started.getTime(),
    details: { ...summary },
  });

  return summary;
}

/** Tasks whose issue vanished from Jira. Each is verified with a direct GET. */
async function detachMissingIssues(project: Project, seen: Set<string>): Promise<number> {
  const linked = await prisma.task.findMany({
    where: { projectId: project.id, jiraIssueId: { not: null }, syncStatus: { not: "DETACHED" } },
    select: { id: true, jiraIssueId: true, jiraIssueKey: true },
  });
  const missing = linked.filter((t) => !seen.has(t.jiraIssueId!));
  if (missing.length === 0) return 0;

  // Safety valve: a permission or configuration problem would make *every*
  // issue look missing. Refuse to mass-detach.
  if (missing.length > Math.max(5, linked.length * 0.2)) {
    await logSync({
      orgId: project.orgId,
      projectId: project.id,
      direction: "INBOUND",
      action: "reconcile.detach",
      level: "WARN",
      message: `${missing.length} of ${linked.length} linked issues were not returned by Jira. Skipping auto-detach; check the integration account's permissions.`,
    });
    return 0;
  }

  let detached = 0;
  for (const task of missing) {
    try {
      await jira.getIssue(task.jiraIssueId!);
    } catch (error) {
      if (error instanceof JiraApiError && error.status === 404) {
        await prisma.task.update({
          where: { id: task.id },
          data: { syncStatus: "DETACHED", syncError: "Issue no longer exists in Jira" },
        });
        detached += 1;
      }
    }
  }
  return detached;
}

/** Queues CREATE jobs for local tasks that never reached Jira. */
export async function queueUnsyncedTasks(projectId: string): Promise<number> {
  const tasks = await prisma.task.findMany({
    where: {
      projectId,
      jiraIssueId: null,
      syncStatus: { in: ["LOCAL_ONLY", "PENDING"] },
    },
    select: { id: true, orgId: true, jiraIssueId: true },
  });
  let queued = 0;
  for (const task of tasks) {
    await prisma.task.update({ where: { id: task.id }, data: { syncStatus: "PENDING" } });
    if (await enqueueSync(task, "CREATE")) queued += 1;
  }
  return queued;
}

// ===========================================================================
// Webhooks
// ===========================================================================

export type WebhookOutcome = "processed" | "duplicate" | "ignored";

/**
 * Handles a verified webhook delivery. The payload is treated as a
 * notification only: the issue is re-read from the API, which gives the
 * latest state and makes out-of-order deliveries harmless.
 */
export async function handleJiraWebhook(
  deliveryId: string,
  payload: { webhookEvent?: string; issue?: { id?: string; key?: string; fields?: { project?: { key?: string } } } },
): Promise<WebhookOutcome> {
  const event = payload.webhookEvent ?? "unknown";
  const issueRef = payload.issue;

  // Idempotency: Jira retries reuse the same delivery identifier
  try {
    await prisma.jiraWebhookEvent.create({
      data: { deliveryId, webhookEvent: event, issueKey: issueRef?.key ?? null, status: "RECEIVED" },
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await prisma.jiraWebhookEvent.findUnique({ where: { deliveryId } });
    if (existing?.status !== "FAILED") return "duplicate";
    await prisma.jiraWebhookEvent.update({
      where: { deliveryId },
      data: { status: "RECEIVED", error: null },
    });
  }

  const done = (status: "PROCESSED" | "IGNORED" | "FAILED", error?: string) =>
    prisma.jiraWebhookEvent.update({
      where: { deliveryId },
      data: { status, error: error ?? null, processedAt: new Date() },
    });

  if (!event.startsWith("jira:issue_") || !issueRef?.id) {
    await done("IGNORED");
    return "ignored";
  }

  const projectKey = issueRef.fields?.project?.key;
  const project = projectKey
    ? await prisma.project.findUnique({ where: { jiraProjectKey: projectKey } })
    : null;
  if (!project) {
    await done("IGNORED");
    return "ignored";
  }

  try {
    let issue: JiraIssue | null = null;
    try {
      issue = await jira.getIssue(issueRef.id);
    } catch (error) {
      if (!(error instanceof JiraApiError && error.status === 404)) throw error;
    }

    if (!issue) {
      // Confirmed deleted (a forged "deleted" event cannot detach a live issue)
      const res = await prisma.task.updateMany({
        where: { jiraIssueId: issueRef.id },
        data: { syncStatus: "DETACHED", syncError: "Issue was deleted in Jira" },
      });
      await logSync({
        orgId: project.orgId,
        projectId: project.id,
        jiraIssueKey: issueRef.key,
        direction: "INBOUND",
        action: "webhook.deleted",
        level: "WARN",
        message: `${issueRef.key} was deleted in Jira; ${res.count} task(s) detached`,
      });
    } else {
      await applyInboundIssue(issue, "webhook");
    }

    await done("PROCESSED");
    return "processed";
  } catch (error) {
    await done("FAILED", errorMessage(error));
    await logSync({
      orgId: project.orgId,
      projectId: project.id,
      jiraIssueKey: issueRef.key,
      direction: "INBOUND",
      action: "webhook.process",
      level: "ERROR",
      message: errorMessage(error),
    });
    throw error;
  }
}
