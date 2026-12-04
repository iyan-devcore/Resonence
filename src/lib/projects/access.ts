import "server-only";

import { auth, currentUser } from "@clerk/nextjs/server";
import { TRPCError } from "@trpc/server";

import { prisma } from "@/lib/db";

export async function getProjectOrThrow(projectId: string, orgId: string) {
  const project = await prisma.project.findFirst({ where: { id: projectId, orgId } });
  if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project not found" });
  return project;
}

export function assertProjectEditable(project: { status: string }) {
  if (project.status === "CLOSED") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "This project is closed. Closed projects are read-only.",
    });
  }
}

/** Closure actions (and project-manager sign-off) are restricted to org admins. */
export async function requireOrgAdmin(action: string) {
  const { orgRole } = await auth();
  if (orgRole !== "org:admin") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: `Only organisation admins can ${action}.`,
    });
  }
}

export async function currentUserName(): Promise<string | null> {
  const user = await currentUser();
  if (!user) return null;
  return (
    [user.firstName, user.lastName].filter(Boolean).join(" ") ||
    user.username ||
    user.primaryEmailAddress?.emailAddress ||
    null
  );
}
