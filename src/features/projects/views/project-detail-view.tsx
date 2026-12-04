"use client";

import { useState } from "react";
import Link from "next/link";
import { useSuspenseQuery } from "@tanstack/react-query";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import { ArrowLeft, ExternalLink, Pencil } from "lucide-react";

import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

import { ProjectStatusBadge } from "../components/badges";
import { ProjectFormDialog } from "../components/project-form-dialog";
import { MonitoringDashboard } from "../components/monitoring-dashboard";
import { TasksPanel } from "../components/tasks-panel";
import { TeamPanel } from "../components/team-panel";
import { ReportsPanel } from "../components/reports-panel";
import { ClosurePanel } from "../components/closure-panel";
import { IntegrationPanel } from "../components/integration-panel";
import { formatDay } from "../lib/format";

const TABS = ["overview", "tasks", "team", "reports", "closure", "integration"] as const;

export function ProjectDetailView({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const { data: project } = useSuspenseQuery(trpc.projects.getById.queryOptions({ id: projectId }));
  const [tab, setTab] = useQueryState("tab", parseAsStringLiteral(TABS).withDefault("overview"));
  const [editing, setEditing] = useState(false);
  const readOnly = project.status === "CLOSED";

  return (
    <div className="flex-1 space-y-5 overflow-y-auto p-3 lg:p-6">
      <div className="space-y-3">
        <Button variant="ghost" size="sm" asChild className="-ml-2 text-muted-foreground">
          <Link href="/projects">
            <ArrowLeft /> All projects
          </Link>
        </Button>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="truncate text-xl font-semibold tracking-tight">{project.name}</h2>
              {project.code && <span className="text-muted-foreground">{project.code}</span>}
              <ProjectStatusBadge status={project.status} />
            </div>
            <p className="text-sm text-muted-foreground">
              {formatDay(project.startDate)} – {formatDay(project.endDate)}
              {project.clientName && <> · Client: {project.clientName}</>}
              {project.managerName && <> · PM: {project.managerName}</>}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {project.jiraProjectUrl && (
              <Button variant="outline" size="sm" asChild>
                <a href={project.jiraProjectUrl} target="_blank" rel="noreferrer">
                  Jira {project.jiraProjectKey} <ExternalLink />
                </a>
              </Button>
            )}
            {!readOnly && (
              <Button variant="outline" size="sm" onClick={() => setEditing(true)}>
                <Pencil /> Edit
              </Button>
            )}
          </div>
        </div>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as (typeof TABS)[number])}>
        <div className="-mx-3 overflow-x-auto px-3 lg:mx-0 lg:px-0">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="tasks">Tasks</TabsTrigger>
            <TabsTrigger value="team">Team</TabsTrigger>
            <TabsTrigger value="reports">Reports</TabsTrigger>
            <TabsTrigger value="closure">Closure</TabsTrigger>
            <TabsTrigger value="integration">Jira</TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="overview" className="pt-3">
          <MonitoringDashboard projectId={projectId} />
        </TabsContent>
        <TabsContent value="tasks" className="pt-3">
          <TasksPanel projectId={projectId} readOnly={readOnly} linked={!!project.jiraProjectKey} />
        </TabsContent>
        <TabsContent value="team" className="pt-3">
          <TeamPanel jiraProjectKey={project.jiraProjectKey} />
        </TabsContent>
        <TabsContent value="reports" className="pt-3">
          <ReportsPanel projectId={projectId} />
        </TabsContent>
        <TabsContent value="closure" className="pt-3">
          <ClosurePanel projectId={projectId} />
        </TabsContent>
        <TabsContent value="integration" className="pt-3">
          <IntegrationPanel projectId={projectId} />
        </TabsContent>
      </Tabs>

      {editing && (
        <ProjectFormDialog open={editing} onOpenChange={setEditing} project={project} />
      )}
    </div>
  );
}
