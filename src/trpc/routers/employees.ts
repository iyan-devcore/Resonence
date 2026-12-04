import { z } from "zod";
import { TRPCError } from "@trpc/server";

import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { getJiraConfig } from "@/lib/jira/config";
import { errorMessage } from "@/lib/jira/logger";
import * as jira from "@/lib/jira/service";
import { enqueueSync } from "@/lib/jira/sync";

import { createTRPCRouter, orgProcedure } from "../init";

const email = z
  .string()
  .trim()
  .toLowerCase()
  .optional()
  .transform((v) => (v ? v : null))
  .pipe(z.email("Enter a valid email").nullable());

const optional = (max: number) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : null));

function uniqueViolation(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
    throw new TRPCError({
      code: "CONFLICT",
      message: "Another employee already uses this email or Jira account.",
    });
  }
  throw error;
}

function requireJira() {
  const config = getJiraConfig();
  if (!config) {
    throw new TRPCError({ code: "PRECONDITION_FAILED", message: "Jira is not configured on the server." });
  }
  return config;
}

export const employeesRouter = createTRPCRouter({
  list: orgProcedure.query(async ({ ctx }) => {
    const employees = await prisma.employee.findMany({
      where: { orgId: ctx.orgId },
      orderBy: [{ active: "desc" }, { name: "asc" }],
      include: { _count: { select: { tasks: true } } },
    });
    return employees.map(({ _count, ...e }) => ({ ...e, taskCount: _count.tasks }));
  }),

  create: orgProcedure
    .input(
      z.object({
        name: z.string().trim().min(1, "Name is required").max(120),
        email,
        designation: optional(120),
        jiraAccountId: optional(128),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      try {
        return await prisma.employee.create({
          data: { ...input, orgId: ctx.orgId },
          select: { id: true },
        });
      } catch (error) {
        uniqueViolation(error);
      }
    }),

  update: orgProcedure
    .input(
      z.object({
        id: z.string(),
        name: z.string().trim().min(1).max(120),
        email,
        designation: optional(120),
        jiraAccountId: z.string().trim().max(128).nullable(),
        active: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...data } = input;
      const existing = await prisma.employee.findFirst({ where: { id, orgId: ctx.orgId } });
      if (!existing) throw new TRPCError({ code: "NOT_FOUND" });
      try {
        await prisma.employee.update({
          where: { id },
          data: { ...data, jiraAccountId: data.jiraAccountId || null },
        });
      } catch (error) {
        uniqueViolation(error);
      }

      // Once a Jira account is linked, push the assignee of their open tasks
      if (!existing.jiraAccountId && data.jiraAccountId) {
        const tasks = await prisma.task.findMany({
          where: {
            assigneeId: id,
            jiraIssueId: { not: null },
            syncStatus: { not: "DETACHED" },
            status: { not: "DONE" },
          },
          select: { id: true, orgId: true, jiraIssueId: true, dirtyFields: true },
        });
        for (const t of tasks) {
          await prisma.task.update({
            where: { id: t.id },
            data: {
              dirtyFields: Array.from(new Set([...t.dirtyFields, "assigneeId"])),
              localUpdatedAt: new Date(),
              syncVersion: { increment: 1 },
              syncStatus: "PENDING",
            },
          });
          await enqueueSync(t, "UPDATE");
        }
      }
      return { ok: true };
    }),

  /** Jira users that can be assigned issues in the project (for linking). */
  searchJiraUsers: orgProcedure
    .input(z.object({ query: z.string().trim().max(100), projectKey: z.string().optional() }))
    .query(async ({ input }) => {
      const config = requireJira();
      try {
        const users = await jira.findAssignableUsers(input.projectKey ?? config.defaultProjectKey, input.query);
        return users
          .filter((u) => u.accountType === undefined || u.accountType === "atlassian")
          .map((u) => ({
            accountId: u.accountId,
            displayName: u.displayName ?? u.accountId,
            emailAddress: u.emailAddress ?? null,
          }));
      } catch (error) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: errorMessage(error) });
      }
    }),

  /** Creates employees for every assignable (human) Jira user in the project. */
  importFromJira: orgProcedure
    .input(z.object({ projectKey: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const config = requireJira();
      let users;
      try {
        users = await jira.findAssignableUsers(input.projectKey ?? config.defaultProjectKey, "");
      } catch (error) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: errorMessage(error) });
      }

      let created = 0;
      let linked = 0;
      for (const user of users) {
        if (user.accountType && user.accountType !== "atlassian") continue; // skip apps/bots
        const existing = await prisma.employee.findUnique({
          where: { orgId_jiraAccountId: { orgId: ctx.orgId, jiraAccountId: user.accountId } },
        });
        if (existing) continue;

        const mail = user.emailAddress?.toLowerCase() ?? null;
        const byEmail = mail
          ? await prisma.employee.findUnique({ where: { orgId_email: { orgId: ctx.orgId, email: mail } } })
          : null;
        if (byEmail) {
          await prisma.employee.update({ where: { id: byEmail.id }, data: { jiraAccountId: user.accountId } });
          linked += 1;
          continue;
        }
        await prisma.employee.create({
          data: {
            orgId: ctx.orgId,
            name: user.displayName ?? "Jira user",
            email: mail,
            jiraAccountId: user.accountId,
          },
        });
        created += 1;
      }
      return { created, linked, total: users.length };
    }),
});
