import type { Metadata } from "next";

import { prefetch, trpc, HydrateClient } from "@/trpc/server";

import { ProjectDetailView } from "@/features/projects/views/project-detail-view";

export const metadata: Metadata = { title: "Project" };

export default async function ProjectPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;

  prefetch(trpc.projects.getById.queryOptions({ id: projectId }));
  prefetch(trpc.jira.status.queryOptions());

  return (
    <HydrateClient>
      <ProjectDetailView projectId={projectId} />
    </HydrateClient>
  );
};
