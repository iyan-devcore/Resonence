import { after } from "next/server";
import { z } from "zod";
import { TRPCError } from "@trpc/server";

import type { Prisma, Task } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { jiraIssueUrl } from "@/lib/jira/config";
import { isSyncableField, type SyncableField } from "@/lib/jira/mappers";
import { pushTaskNow, queueTaskSync } from "@/lib/jira/sync";
import { assertProjectEditable, getProjectOrThrow } from "@/lib/projects/access";

import { createTRPCRouter, orgProcedure } from "../init";

const statusEnum = z.enum(["TODO", "IN_PROGRESS", "IN_REVIEW", "BLOCKED", "DONE"]);
const priorityEnum = z.enum(["LOWEST", "LOW", "MEDIUM", "HIGH", "HIGHEST"]);
const typeEnum = z.enum(["TASK", "STORY", "BUG", "EPIC"]);

/**
 * Due dates are calendar days: normalise to 00:00 UTC.
 * undefined = "not provided" (leave unchanged), null = clear.
 */
const dueDate = z
  .date()
  .nullable()
  .optional()
  .transform((d) =>
    d === undefined
      ? undefined
      : d === null
        ? null
        : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()))
  );

/** undefined = "not provided", empty string = clear (null). */
const description = z
  .string()
  .trim()
  .max(20_000)
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v ? v : null));

const taskFields = {
  title: z.string().trim().min(1, "Title is required").max(255),
  description,
  status: statusEnum,
  priority: priorityEnum,
  type: typeEnum,
  assigneeId: z.string().nullable().optional().transform((v) => v ?? null),
  dueDate,
};

async function assertAssigneeInOrg(assigneeId: string | null, orgId: string) {
  if (!assigneeId) return;
  const employee = await prisma.employee.findFirst({ where: { id: assigneeId, orgId } });
  if (!employee) throw new TRPCError({ code: "BAD_REQUEST", message: "Unknown assignee" });
}

/** Lifecycle timestamps derived from a status change. */
function statusTimestamps(
  previous: Pick<Task, "status" | "startedAt" | "completedAt"> | null,
  next: Task["status"],
) {
  const now = new Date();
  return {
    startedAt: next !== "TODO" ? (previous?.startedAt ?? now) : (previous?.startedAt ?? null),
    completedAt: next === "DONE" ? (previous?.status === "DONE" ? previous.completedAt : now) : null,
  };
}

/** Pushes the task to Jira after the response is sent (job is already durable). */
async function scheduleJiraPush(taskId: string) {
  if (await queueTaskSync(taskId)) {
    after(() => pushTaskNow(taskId));
  }
}

const sameDay = (a: Date | null, b: Date | null) =>
  (a?.getTime() ?? null) === (b?.getTime() ?? null);

export const tasksRouter = createTRPCRouter({
  list: orgProcedure
    .input(
      z.object({
        projectId: z.string(),
        status: statusEnum.optional(),
        assigneeId: z.string().optional(),
        search: z.string().trim().max(100).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      await getProjectOrThrow(input.projectId, ctx.orgId);
      const tasks = await prisma.task.findMany({
        where: {
          projectId: input.projectId,
          orgId: ctx.orgId,
          ...(input.status ? { status: input.status } : {}),
          ...(input.assigneeId
            ? { assigneeId: input.assigneeId === "unassigned" ? null : input.assigneeId }
            : {}),
          ...(input.search
            ? {
                OR: [
                  { title: { contains: input.search, mode: "insensitive" } },
                  { jiraIssueKey: { contains: input.search, mode: "insensitive" } },
                ],
              }
            : {}),
        },
        include: { assignee: { select: { id: true, name: true } } },
        orderBy: [{ updatedAt: "desc" }],
        take: 500,
      });
      return tasks.map((t) => ({
        ...t,
        jiraUrl: t.jiraIssueKey ? jiraIssueUrl(t.jiraIssueKey) : null,
      }));
    }),

  create: orgProcedure
    .input(z.object({ projectId: z.string(), ...taskFields }))
    .mutation(async ({ ctx, input }) => {
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      assertProjectEditable(project);
      await assertAssigneeInOrg(input.assigneeId, ctx.orgId);

      const task = await prisma.task.create({
        data: {
          orgId: ctx.orgId,
          projectId: project.id,
          title: input.title,
          description: input.description ?? null,
          status: input.status,
          priority: input.priority,
          type: input.type,
          assigneeId: input.assigneeId,
          dueDate: input.dueDate ?? null,
          ...statusTimestamps(null, input.status),
          syncStatus: project.jiraProjectKey ? "PENDING" : "LOCAL_ONLY",
        },
      });

      await scheduleJiraPush(task.id);
      return { id: task.id };
    }),

  update: orgProcedure
    .input(
      z.object({
        id: z.string(),
        title: taskFields.title.optional(),
        description,
        status: statusEnum.optional(),
        priority: priorityEnum.optional(),
        type: typeEnum.optional(),
        assigneeId: z.string().nullable().optional(),
        dueDate: dueDate,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const task = await prisma.task.findFirst({
        where: { id: input.id, orgId: ctx.orgId },
        include: { project: true },
      });
      if (!task) throw new TRPCError({ code: "NOT_FOUND" });
      assertProjectEditable(task.project);
      if (input.assigneeId !== undefined) await assertAssigneeInOrg(input.assigneeId, ctx.orgId);

      // Work out which synchronised fields actually changed
      const changed: SyncableField[] = [];
      const data: Prisma.TaskUpdateInput = {};

      if (input.title !== undefined && input.title !== task.title) {
        data.title = input.title;
        changed.push("title");
      }
      if (input.description !== undefined && input.description !== task.description) {
        data.description = input.description;
        changed.push("description");
      }
      if (input.priority && input.priority !== task.priority) {
        data.priority = input.priority;
        changed.push("priority");
      }
      if (input.assigneeId !== undefined && input.assigneeId !== task.assigneeId) {
        data.assignee = input.assigneeId
          ? { connect: { id: input.assigneeId } }
          : { disconnect: true };
        changed.push("assigneeId");
      }
      if (input.dueDate !== undefined && !sameDay(input.dueDate, task.dueDate)) {
        data.dueDate = input.dueDate;
        changed.push("dueDate");
      }
      if (input.status && input.status !== task.status) {
        data.status = input.status;
        Object.assign(data, statusTimestamps(task, input.status));
        changed.push("status");
      }
      // Issue type is set when the Jira issue is created; later changes stay local
      if (input.type && input.type !== task.type) data.type = input.type;

      if (Object.keys(data).length === 0) return { id: task.id, changed: [] };

      const linked = !!task.project.jiraProjectKey && task.syncStatus !== "DETACHED";
      const syncChanged = changed.filter(isSyncableField);

      await prisma.task.update({
        where: { id: task.id },
        data: {
          ...data,
          ...(syncChanged.length > 0
            ? {
                localUpdatedAt: new Date(),
                syncVersion: { increment: 1 },
                ...(linked
                  ? {
                      dirtyFields: Array.from(new Set([...task.dirtyFields, ...syncChanged])),
                      syncStatus: "PENDING",
                    }
                  : {}),
              }
            : {}),
        },
      });

      if (linked && syncChanged.length > 0) await scheduleJiraPush(task.id);
      return { id: task.id, changed };
    }),

  delete: orgProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const task = await prisma.task.findFirst({
        where: { id: input.id, orgId: ctx.orgId },
        include: { project: true },
      });
      if (!task) throw new TRPCError({ code: "NOT_FOUND" });
      assertProjectEditable(task.project);
      if (task.jiraIssueId && task.syncStatus !== "DETACHED") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This task is linked to ${task.jiraIssueKey}. Delete or close the issue in Jira; the task will follow.`,
        });
      }
      await prisma.task.delete({ where: { id: task.id } });
      return { ok: true };
    }),

  retrySync: orgProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const task = await prisma.task.findFirst({
        where: { id: input.id, orgId: ctx.orgId },
        include: { project: true },
      });
      if (!task) throw new TRPCError({ code: "NOT_FOUND" });
      if (!task.project.jiraProjectKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Project is not linked to Jira." });
      }
      await prisma.jiraSyncJob.updateMany({
        where: { taskId: task.id, status: "FAILED" },
        data: { status: "CANCELLED", lastError: "Replaced by manual retry" },
      });
      await prisma.task.update({
        where: { id: task.id },
        data: { syncStatus: "PENDING", syncError: null },
      });
      await scheduleJiraPush(task.id);
      return { ok: true };
    }),
});
