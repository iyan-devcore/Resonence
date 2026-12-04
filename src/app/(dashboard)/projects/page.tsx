import type { Metadata } from "next";

import { prefetch, trpc, HydrateClient } from "@/trpc/server";

import { ProjectsView } from "@/features/projects/views/projects-view";

export const metadata: Metadata = { title: "Projects" };

export default async function ProjectsPage() {
  prefetch(trpc.projects.list.queryOptions());
  prefetch(trpc.jira.status.queryOptions());

  return (
    <HydrateClient>
      <ProjectsView />
    </HydrateClient>
  );
};
