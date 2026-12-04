import { z } from "zod";
import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";
import { env } from "@/lib/env";
import {
  getJiraConfig,
  getMissingJiraVars,
  JIRA_PROJECT_KEY_PATTERN,
} from "@/lib/jira/config";
import { errorMessage } from "@/lib/jira/logger";
import { jiraIssueToTaskFields } from "@/lib/jira/mappers";
import { getSchedulerStatus } from "@/lib/jira/scheduler";
import * as jira from "@/lib/jira/service";
import { processDueJobs, reconcileProject, retryFailedJob } from "@/lib/jira/sync";
import { getProjectOrThrow } from "@/lib/projects/access";

import { createTRPCRouter, orgProcedure } from "../init";

function requireJira() {
  const config = getJiraConfig();
  if (!config) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: `Jira is not configured. Missing: ${getMissingJiraVars().join(", ")}`,
    });
  }
  return config;
}

const projectKey = z.string().trim().toUpperCase().regex(JIRA_PROJECT_KEY_PATTERN);

export const jiraRouter = createTRPCRouter({
  /** Configuration and health of the integration (never returns secrets). */
  status: orgProcedure.query(async ({ ctx }) => {
    const config = getJiraConfig();
    const [scheduler, pendingJobs, failedJobs] = await Promise.all([
      getSchedulerStatus(),
      prisma.jiraSyncJob.count({ where: { orgId: ctx.orgId, status: { in: ["PENDING", "PROCESSING"] } } }),
      prisma.jiraSyncJob.count({ where: { orgId: ctx.orgId, status: "FAILED" } }),
    ]);
    return {
      configured: !!config,
      missingVars: getMissingJiraVars(),
      baseUrl: config?.baseUrl ?? null,
      accountEmail: config?.email ?? null,
      defaultProjectKey: env.JIRA_PROJECT_KEY,
      webhookSecretSet: !!env.JIRA_WEBHOOK_SECRET,
      cronSecretSet: !!env.CRON_SECRET,
      schedulerIntervalMinutes: env.JIRA_SCHEDULER_INTERVAL_MINUTES,
      reportTimeZone: env.REPORT_TIMEZONE,
      webhookUrl: `${env.APP_URL.replace(/\/+$/, "")}/api/jira/webhook`,
      cronUrl: `${env.APP_URL.replace(/\/+$/, "")}/api/jira/cron`,
      scheduler: scheduler
        ? { lastRunAt: scheduler.lastRunAt, running: !!scheduler.lockedUntil && scheduler.lockedUntil > new Date() }
        : null,
      pendingJobs,
      failedJobs,
    };
  }),

  testConnection: orgProcedure
    .input(z.object({ projectKey: projectKey.optional() }))
    .mutation(async ({ input }) => jira.checkConnection(input.projectKey)),

  projectInfo: orgProcedure
    .input(z.object({ projectKey }))
    .query(async ({ input }) => {
      const config = requireJira();
      try {
        const project = await jira.getProject(input.projectKey);
        return {
          id: project.id,
          key: project.key,
          name: project.name,
          description: project.description ?? null,
          style: project.style === "next-gen" ? "Team-managed" : "Company-managed",
          lead: project.lead?.displayName ?? null,
          issueTypes: (project.issueTypes ?? []).map((t) => t.name),
          url: `${config.baseUrl}/browse/${project.key}`,
        };
      } catch (error) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: errorMessage(error) });
      }
    }),

  /** Issues currently in the linked Jira project (live, paginated). */
  issues: orgProcedure
    .input(z.object({ projectId: z.string(), cursor: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      const config = requireJira();
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      if (!project.jiraProjectKey) return { issues: [], nextCursor: null };

      try {
        const page = await jira.searchIssues(
          `project = "${project.jiraProjectKey}" ORDER BY updated DESC`,
          { maxResults: 50, nextPageToken: input.cursor },
        );
        const ids = page.issues.map((i) => i.id);
        const linked = new Set(
          (
            await prisma.task.findMany({
              where: { jiraIssueId: { in: ids } },
              select: { jiraIssueId: true },
            })
          ).map((t) => t.jiraIssueId),
        );
        return {
          issues: page.issues.map((issue) => {
            const f = jiraIssueToTaskFields(issue);
            return {
              id: issue.id,
              key: issue.key,
              summary: f.title,
              status: issue.fields.status?.name ?? "-",
              mappedStatus: f.status,
              priority: issue.fields.priority?.name ?? null,
              type: issue.fields.issuetype?.name ?? null,
              assignee: issue.fields.assignee?.displayName ?? null,
              dueDate: issue.fields.duedate ?? null,
              updated: f.jiraUpdatedAt,
              linked: linked.has(issue.id),
              url: `${config.baseUrl}/browse/${issue.key}`,
            };
          }),
          nextCursor: page.isLast ? null : (page.nextPageToken ?? null),
        };
      } catch (error) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: errorMessage(error) });
      }
    }),

  /** Push queued changes, then pull from Jira. `full` also detects deletions. */
  syncNow: orgProcedure
    .input(z.object({ projectId: z.string(), full: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      requireJira();
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      if (!project.jiraProjectKey) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Link this project to Jira first." });
      }
      try {
        const jobs = await processDueJobs({ limit: 50, orgId: ctx.orgId });
        const reconcile = await reconcileProject(project.id, { full: input.full });
        return { jobs, reconcile };
      } catch (error) {
        throw new TRPCError({ code: "BAD_GATEWAY", message: errorMessage(error) });
      }
    }),

  logs: orgProcedure
    .input(
      z.object({
        projectId: z.string().optional(),
        level: z.enum(["INFO", "WARN", "ERROR"]).optional(),
        limit: z.number().int().min(1).max(200).default(100),
      }),
    )
    .query(async ({ ctx, input }) =>
      prisma.jiraSyncLog.findMany({
        where: {
          orgId: ctx.orgId,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          ...(input.level ? { level: input.level } : {}),
        },
        orderBy: { createdAt: "desc" },
        take: input.limit,
      }),
    ),

  failedJobs: orgProcedure.query(async ({ ctx }) =>
    prisma.jiraSyncJob.findMany({
      where: { orgId: ctx.orgId, status: "FAILED" },
      include: { task: { select: { id: true, title: true, jiraIssueKey: true, projectId: true } } },
      orderBy: { updatedAt: "desc" },
      take: 50,
    }),
  ),

  retryJob: orgProcedure
    .input(z.object({ jobId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      requireJira();
      await retryFailedJob(input.jobId, ctx.orgId);
      return { ok: true };
    }),
});
