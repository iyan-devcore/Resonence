import { z } from "zod";
import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";
import { getJiraConfig, JIRA_PROJECT_KEY_PATTERN } from "@/lib/jira/config";
import { JiraApiError } from "@/lib/jira/client";
import { errorMessage, logSync } from "@/lib/jira/logger";
import * as jira from "@/lib/jira/service";
import { queueUnsyncedTasks, reconcileProject } from "@/lib/jira/sync";
import {
  assertProjectEditable,
  currentUserName,
  getProjectOrThrow,
  requireOrgAdmin,
} from "@/lib/projects/access";
import { loadProjectMetricsData } from "@/lib/projects/data";
import {
  computeHealth,
  computeSummary,
} from "@/features/projects/lib/metrics";
import { buildClosureReport } from "@/features/projects/lib/report-builders";

import { createTRPCRouter, orgProcedure } from "../init";

const optionalText = (max: number) =>
  z.string().trim().max(max).optional().transform((v) => (v ? v : null));

const projectFields = {
  name: z.string().trim().min(1, "Name is required").max(120),
  code: optionalText(20),
  description: optionalText(2000),
  objectives: optionalText(4000),
  clientName: optionalText(120),
  managerName: optionalText(120),
  startDate: z.date(),
  endDate: z.date(),
};

const jiraKey = z
  .string()
  .trim()
  .toUpperCase()
  .regex(JIRA_PROJECT_KEY_PATTERN, "Enter a valid Jira project key, e.g. KAN");

async function linkProjectToJira(projectId: string, orgId: string, key: string) {
  if (!getJiraConfig()) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Jira is not configured on the server. See the Integration tab.",
    });
  }

  const other = await prisma.project.findUnique({ where: { jiraProjectKey: key } });
  if (other && other.id !== projectId) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `Jira project ${key} is already linked to "${other.orgId === orgId ? other.name : "another workspace"}".`,
    });
  }

  let remote;
  try {
    remote = await jira.getProject(key, { fresh: true });
  } catch (error) {
    throw new TRPCError({
      code: "BAD_REQUEST",
      message:
        error instanceof JiraApiError && error.status === 404
          ? `Jira project ${key} was not found, or the integration account cannot browse it.`
          : `Could not reach Jira: ${errorMessage(error)}`,
    });
  }

  await prisma.project.update({
    where: { id: projectId },
    data: {
      jiraProjectKey: remote.key,
      jiraProjectId: remote.id,
      jiraProjectName: remote.name,
      jiraLastReconciledAt: null,
      jiraLastFullReconcileAt: null,
    },
  });

  await logSync({
    orgId,
    projectId,
    direction: "SYSTEM",
    action: "project.link",
    message: `Linked to Jira project ${remote.key} (${remote.name})`,
  });

  // Initial import of existing issues + push of existing local tasks
  const summary = await reconcileProject(projectId, { full: true });
  await queueUnsyncedTasks(projectId);
  return summary;
}

export const projectsRouter = createTRPCRouter({
  list: orgProcedure.query(async ({ ctx }) => {
    const projects = await prisma.project.findMany({
      where: { orgId: ctx.orgId },
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
    });
    const tasks = await prisma.task.findMany({
      where: { orgId: ctx.orgId },
      select: {
        id: true,
        title: true,
        projectId: true,
        status: true,
        priority: true,
        type: true,
        assigneeId: true,
        dueDate: true,
        completedAt: true,
        createdAt: true,
      },
    });
    const now = new Date();

    return projects.map((project) => {
      const own = tasks.filter((t) => t.projectId === project.id);
      const summary = computeSummary(own, now);
      return {
        ...project,
        closureSnapshot: undefined,
        summary,
        health: computeHealth(own, project, now, summary),
      };
    });
  }),

  getById: orgProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ ctx, input }) => {
      const project = await prisma.project.findFirst({
        where: { id: input.id, orgId: ctx.orgId },
        include: { approvals: { orderBy: { role: "asc" } } },
      });
      if (!project) throw new TRPCError({ code: "NOT_FOUND" });
      const config = getJiraConfig();
      return {
        ...project,
        closureSnapshot: undefined,
        jiraProjectUrl:
          config && project.jiraProjectKey
            ? `${config.baseUrl}/browse/${project.jiraProjectKey}`
            : null,
      };
    }),

  create: orgProcedure
    .input(
      z
        .object({ ...projectFields, jiraProjectKey: jiraKeyOptional() })
        .refine((v) => v.endDate >= v.startDate, {
          message: "End date must be on or after the start date",
          path: ["endDate"],
        }),
    )
    .mutation(async ({ ctx, input }) => {
      const { jiraProjectKey, ...data } = input;
      const project = await prisma.project.create({
        data: { ...data, orgId: ctx.orgId },
      });

      let linkError: string | null = null;
      if (jiraProjectKey) {
        try {
          await linkProjectToJira(project.id, ctx.orgId, jiraProjectKey);
        } catch (error) {
          // Keep the project; the user can link again from the Integration tab
          linkError = errorMessage(error);
        }
      }
      return { id: project.id, linkError };
    }),

  update: orgProcedure
    .input(
      z.object({
        id: z.string(),
        ...projectFields,
        status: z.enum(["ACTIVE", "ON_HOLD"]).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const project = await getProjectOrThrow(input.id, ctx.orgId);
      assertProjectEditable(project);
      if (input.endDate < input.startDate) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "End date must be on or after the start date" });
      }
      const { id, status, ...data } = input;
      if (status && project.status === "CLOSURE_PENDING") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Withdraw the closure request first." });
      }
      return prisma.project.update({
        where: { id },
        data: { ...data, ...(status ? { status } : {}) },
        select: { id: true },
      });
    }),

  linkJira: orgProcedure
    .input(z.object({ projectId: z.string(), jiraProjectKey: jiraKey }))
    .mutation(async ({ ctx, input }) => {
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      assertProjectEditable(project);
      if (project.jiraProjectKey && project.jiraProjectKey !== input.jiraProjectKey) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: `This project is already linked to ${project.jiraProjectKey}.`,
        });
      }
      return linkProjectToJira(project.id, ctx.orgId, input.jiraProjectKey);
    }),

  // ---------------------------------------------------------------------
  // Closure workflow: ACTIVE -> CLOSURE_PENDING -> (PM + client approve) -> CLOSED
  // ---------------------------------------------------------------------

  initiateClosure: orgProcedure
    .input(
      z.object({
        projectId: z.string(),
        finalOutcome: z.string().trim().min(10, "Describe the final outcome (at least 10 characters)").max(5000),
        lessonsLearned: optionalText(5000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await requireOrgAdmin("start project closure");
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      if (project.status === "CLOSED") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Project is already closed." });
      }
      // Any earlier sign-off applied to an earlier version of the report
      await prisma.$transaction([
        prisma.projectApproval.deleteMany({ where: { projectId: project.id } }),
        prisma.project.update({
          where: { id: project.id },
          data: {
            status: "CLOSURE_PENDING",
            closureRequestedAt: new Date(),
            finalOutcome: input.finalOutcome,
            lessonsLearned: input.lessonsLearned,
          },
        }),
      ]);
      return { ok: true };
    }),

  withdrawClosure: orgProcedure
    .input(z.object({ projectId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await requireOrgAdmin("withdraw a closure request");
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      if (project.status !== "CLOSURE_PENDING") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "No closure request to withdraw." });
      }
      await prisma.$transaction([
        prisma.projectApproval.deleteMany({ where: { projectId: project.id } }),
        prisma.project.update({
          where: { id: project.id },
          data: { status: "ACTIVE", closureRequestedAt: null },
        }),
      ]);
      return { ok: true };
    }),

  recordApproval: orgProcedure
    .input(
      z.object({
        projectId: z.string(),
        role: z.enum(["PROJECT_MANAGER", "CLIENT"]),
        decision: z.enum(["APPROVED", "REJECTED"]),
        approverName: z.string().trim().min(2).max(120),
        approverEmail: z
          .string()
          .trim()
          .optional()
          .transform((v) => (v ? v : null))
          .pipe(z.email().nullable()),
        approverTitle: optionalText(120),
        comments: optionalText(2000),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      if (input.role === "PROJECT_MANAGER") {
        await requireOrgAdmin("record the project manager's approval");
      }
      const project = await getProjectOrThrow(input.projectId, ctx.orgId);
      if (project.status !== "CLOSURE_PENDING") {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Approvals can only be recorded while closure is pending.",
        });
      }
      if (input.decision === "REJECTED" && !input.comments) {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Add a comment explaining the rejection." });
      }

      const recordedByName = await currentUserName();
      const data = {
        decision: input.decision,
        approverName: input.approverName,
        approverEmail: input.approverEmail,
        approverTitle: input.approverTitle,
        comments: input.comments,
        recordedByUserId: ctx.userId,
        recordedByName,
        decidedAt: new Date(),
      };
      await prisma.projectApproval.upsert({
        where: { projectId_role: { projectId: project.id, role: input.role } },
        create: { ...data, orgId: ctx.orgId, projectId: project.id, role: input.role },
        update: data,
      });
      return { ok: true };
    }),

  close: orgProcedure
    .input(z.object({ projectId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await requireOrgAdmin("close a project");
      const data = await loadProjectMetricsData(input.projectId, ctx.orgId);
      if (!data) throw new TRPCError({ code: "NOT_FOUND" });
      if (data.project.status !== "CLOSURE_PENDING") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "Start the closure process first." });
      }

      const approvals = await prisma.projectApproval.findMany({ where: { projectId: input.projectId } });
      const missing = (["PROJECT_MANAGER", "CLIENT"] as const).filter(
        (role) => approvals.find((a) => a.role === role)?.decision !== "APPROVED",
      );
      if (missing.length > 0) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: `Final closure requires approval from: ${missing
            .map((r) => (r === "CLIENT" ? "the client" : "the project manager"))
            .join(" and ")}.`,
        });
      }

      const closedAt = new Date();
      const snapshot = buildClosureReport({
        project: { ...data.project, status: "CLOSED", closedAt },
        tasks: data.tasks,
        employees: data.employees,
        approvals,
        now: closedAt,
      });

      // Guard against a concurrent withdraw/close
      const res = await prisma.project.updateMany({
        where: { id: input.projectId, status: "CLOSURE_PENDING" },
        data: {
          status: "CLOSED",
          closedAt,
          closedByUserId: ctx.userId,
          closureSnapshot: JSON.parse(JSON.stringify(snapshot)),
        },
      });
      if (res.count === 0) {
        throw new TRPCError({ code: "CONFLICT", message: "Project state changed; reload and try again." });
      }
      await logSync({
        orgId: ctx.orgId,
        projectId: input.projectId,
        direction: "SYSTEM",
        action: "project.close",
        message: `Project closed with ${snapshot.summary.completed}/${snapshot.summary.total} tasks complete`,
      });
      return { ok: true };
    }),
});

function jiraKeyOptional() {
  return z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v.toUpperCase() : null))
    .pipe(z.string().regex(JIRA_PROJECT_KEY_PATTERN, "Enter a valid Jira project key, e.g. KAN").nullable());
}
