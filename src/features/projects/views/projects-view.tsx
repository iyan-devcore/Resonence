"use client";

import { useState } from "react";
import Link from "next/link";
import { useSuspenseQuery } from "@tanstack/react-query";
import { FolderKanban, Plus, PlugZap } from "lucide-react";

import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

import { HealthBadge, ProjectStatusBadge } from "../components/badges";
import { ProjectFormDialog } from "../components/project-form-dialog";
import { formatDay } from "../lib/format";

export function ProjectsView() {
  const trpc = useTRPC();
  const { data: projects } = useSuspenseQuery(trpc.projects.list.queryOptions());
  const { data: jira } = useSuspenseQuery(trpc.jira.status.queryOptions());
  const [creating, setCreating] = useState(false);

  return (
    <div className="flex-1 space-y-6 overflow-y-auto p-3 lg:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">Projects</h2>
          <p className="text-sm text-muted-foreground">
            Track delivery, sync tasks with Jira and produce progress and closure reports.
          </p>
        </div>
        <Button onClick={() => setCreating(true)}>
          <Plus /> New project
        </Button>
      </div>

      {!jira.configured && (
        <div className="flex items-start gap-3 rounded-lg border border-dashed p-4 text-sm">
          <PlugZap className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div>
            <p className="font-medium">Jira is not connected</p>
            <p className="text-muted-foreground">
              Projects work locally. To sync with Jira, set {jira.missingVars.join(", ")} on the
              server (see docs/jira-integration/SETUP.md) and restart.
            </p>
          </div>
        </div>
      )}

      {projects.length === 0 ? (
        <Empty className="border">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <FolderKanban />
            </EmptyMedia>
            <EmptyTitle>No projects yet</EmptyTitle>
            <EmptyDescription>
              Create a project and link it to Jira project {jira.defaultProjectKey} to import its issues.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button onClick={() => setCreating(true)}>
              <Plus /> New project
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.map((p) => (
            <Link key={p.id} href={`/projects/${p.id}`} className="group">
              <Card className="h-full gap-4 transition-colors group-hover:border-foreground/20">
                <CardHeader className="gap-2">
                  <div className="flex items-start justify-between gap-2">
                    <CardTitle className="line-clamp-2 text-base">
                      {p.name}
                      {p.code && <span className="ml-1.5 font-normal text-muted-foreground">{p.code}</span>}
                    </CardTitle>
                    <ProjectStatusBadge status={p.status} />
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <HealthBadge status={p.health.status} />
                    {p.jiraProjectKey ? <span>Jira {p.jiraProjectKey}</span> : <span>Not linked to Jira</span>}
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-muted-foreground">Completion</span>
                      <span className="font-medium tabular-nums">{p.summary.completionPct}%</span>
                    </div>
                    <Progress value={p.summary.completionPct} aria-label="Completion" />
                  </div>
                  <dl className="grid grid-cols-3 gap-2 text-xs">
                    <div>
                      <dt className="text-muted-foreground">Tasks</dt>
                      <dd className="font-medium tabular-nums">{p.summary.total}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Done</dt>
                      <dd className="font-medium tabular-nums">{p.summary.completed}</dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Overdue</dt>
                      <dd className="font-medium tabular-nums">{p.summary.overdue}</dd>
                    </div>
                  </dl>
                  <p className="text-xs text-muted-foreground">
                    {formatDay(p.startDate)} – {formatDay(p.endDate)}
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}

      {creating && (
        <ProjectFormDialog
          open={creating}
          onOpenChange={setCreating}
          defaultJiraKey={jira.configured ? jira.defaultProjectKey : null}
        />
      )}
    </div>
  );
}
