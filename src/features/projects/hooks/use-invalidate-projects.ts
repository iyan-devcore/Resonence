"use client";

import { useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";

import { useTRPC } from "@/trpc/client";

/** Refreshes every project-module query after a mutation. */
export function useInvalidateProjects() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  return useCallback(
    () =>
      Promise.all(
        [
          trpc.projects.pathKey(),
          trpc.tasks.pathKey(),
          trpc.employees.pathKey(),
          trpc.monitoring.pathKey(),
          trpc.jira.pathKey(),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
    [trpc, queryClient],
  );
}
