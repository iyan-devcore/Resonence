"use client";

import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { parseAsString, useQueryStates } from "nuqs";
import {
  Bar,
  BarChart,
  CartesianGrid,
  LabelList,
  Line,
  LineChart,
  XAxis,
  YAxis,
} from "recharts";
import { AlertTriangle, CalendarClock, X } from "lucide-react";

import { useTRPC } from "@/trpc/client";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

import { TASK_STATUS_LABELS, TASK_STATUSES } from "../data/constants";
import { fromDateInput, formatDay } from "../lib/format";
import { HealthBadge, PriorityBadge, STATUS_COLORS } from "./badges";

const filterParams = {
  from: parseAsString.withDefault(""),
  to: parseAsString.withDefault(""),
  employee: parseAsString.withDefault(""),
};

// Validated categorical slots 1-2 (see dataviz palette): blue, orange
const burnUpConfig = {
  completed: { label: "Completed", color: "#2a78d6" },
  scope: { label: "Total scope", color: "#eb6834" },
} satisfies ChartConfig;

const statusConfig = {
  count: { label: "Tasks", color: "#2a78d6" },
} satisfies ChartConfig;

function StatTile({
  label,
  value,
  hint,
  alert,
}: {
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  alert?: boolean;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="space-y-1 px-4">
        <p className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
          {alert && <AlertTriangle className="size-3.5" style={{ color: STATUS_COLORS.critical }} aria-hidden />}
          {label}
        </p>
        <p className="text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
        {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      </CardContent>
    </Card>
  );
}

const shortDate = (key: string) =>
  new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${key}T00:00:00Z`),
  );

export function MonitoringDashboard({ projectId }: { projectId: string }) {
  const trpc = useTRPC();
  const [filters, setFilters] = useQueryStates(filterParams);
  const employees = useQuery(trpc.employees.list.queryOptions());

  const { data, isLoading, isError, error } = useQuery({
    ...trpc.monitoring.dashboard.queryOptions({
      projectId,
      from: fromDateInput(filters.from),
      to: fromDateInput(filters.to),
      employeeId: filters.employee || null,
    }),
    placeholderData: keepPreviousData,
  });

  const filterBar = (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border p-3">
      <div className="grid gap-1">
        <Label htmlFor="f-from" className="text-xs">Created from</Label>
        <Input
          id="f-from"
          type="date"
          className="h-8 w-40"
          value={filters.from}
          max={filters.to || undefined}
          onChange={(e) => setFilters({ from: e.target.value || null })}
        />
      </div>
      <div className="grid gap-1">
        <Label htmlFor="f-to" className="text-xs">Created to</Label>
        <Input
          id="f-to"
          type="date"
          className="h-8 w-40"
          value={filters.to}
          min={filters.from || undefined}
          onChange={(e) => setFilters({ to: e.target.value || null })}
        />
      </div>
      <div className="grid gap-1">
        <Label className="text-xs">Employee</Label>
        <Select
          value={filters.employee || "all"}
          onValueChange={(v) => setFilters({ employee: v === "all" ? null : v })}
        >
          <SelectTrigger size="sm" className="w-48">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All employees</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {employees.data?.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {(filters.from || filters.to || filters.employee) && (
        <Button variant="ghost" size="sm" onClick={() => setFilters({ from: null, to: null, employee: null })}>
          <X /> Reset
        </Button>
      )}
      <p className="basis-full text-xs text-muted-foreground">
        Dates filter tasks by creation date. Project health always reflects the whole project.
      </p>
    </div>
  );

  if (isError) {
    return (
      <div className="space-y-4">
        {filterBar}
        <p className="text-sm text-destructive">Could not load the dashboard: {error.message}</p>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="space-y-4">
        {filterBar}
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[...Array(8)].map((_, i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
        <Skeleton className="h-72" />
      </div>
    );
  }

  const { summary, health } = data;
  const statusData = TASK_STATUSES.map((s) => ({
    status: TASK_STATUS_LABELS[s],
    count: summary.byStatus[s],
  }));
  const lastIndex = data.burnUp.length - 1;

  return (
    <div className="space-y-4">
      {filterBar}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile label="Total tasks" value={summary.total} />
        <StatTile
          label="Completed"
          value={summary.completed}
          hint={`${summary.completionPct}% of all tasks`}
        />
        <StatTile label="In progress" value={summary.inProgress} hint="Includes in review" />
        <StatTile
          label="Pending"
          value={summary.pending}
          hint={summary.blocked > 0 ? `${summary.blocked} blocked` : "Not started"}
        />
        <StatTile label="Overdue" value={summary.overdue} alert={summary.overdue > 0} />
        <StatTile
          label="High priority (open)"
          value={summary.highPriorityOpen}
          hint={`${summary.highPriorityTotal} high priority in total`}
        />
        <StatTile
          label="Completion"
          value={`${summary.completionPct}%`}
          hint={<Progress value={summary.completionPct} className="mt-1.5 h-1.5" aria-label="Completion" />}
        />
        <Card className="gap-1 py-4">
          <CardContent className="space-y-1.5 px-4">
            <p className="text-xs font-medium text-muted-foreground">Project health</p>
            <HealthBadge status={health.status} className="text-sm" />
            <p className="text-xs text-muted-foreground">
              {health.actualPct}% done · {health.expectedPct}% of schedule elapsed
            </p>
          </CardContent>
        </Card>
      </div>

      {health.status !== "ON_TRACK" && (
        <ul className="space-y-1 rounded-lg border p-3 text-sm">
          {health.reasons.map((r) => (
            <li key={r} className="flex gap-2">
              <span className="text-muted-foreground" aria-hidden>•</span>
              {r}
            </li>
          ))}
        </ul>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="text-base">Burn-up</CardTitle>
            <CardDescription>Cumulative scope vs completed tasks ({data.timezone})</CardDescription>
          </CardHeader>
          <CardContent>
            {data.burnUp.length < 2 ? (
              <p className="py-12 text-center text-sm text-muted-foreground">Not enough history yet.</p>
            ) : (
              <ChartContainer config={burnUpConfig} className="aspect-auto h-64 w-full">
                <LineChart data={data.burnUp} margin={{ top: 8, right: 84, left: 0, bottom: 0 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis
                    dataKey="date"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    minTickGap={32}
                    tickFormatter={shortDate}
                  />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} width={32} />
                  <ChartTooltip
                    cursor
                    content={<ChartTooltipContent labelFormatter={(v) => shortDate(String(v))} />}
                  />
                  <ChartLegend content={<ChartLegendContent />} />
                  {(["scope", "completed"] as const).map((key) => (
                    <Line
                      key={key}
                      dataKey={key}
                      type="linear"
                      stroke={`var(--color-${key})`}
                      strokeWidth={2}
                      dot={false}
                      activeDot={{ r: 4 }}
                      isAnimationActive={false}
                      label={(props: { index?: number; x?: number; y?: number; value?: number }) =>
                        props.index === lastIndex ? (
                          <text
                            key={`${key}-end`}
                            x={(props.x ?? 0) + 8}
                            y={(props.y ?? 0) + 4}
                            className="fill-foreground text-xs"
                          >
                            {burnUpConfig[key].label}: {props.value}
                          </text>
                        ) : (
                          <g key={`${key}-${props.index}`} />
                        )
                      }
                    />
                  ))}
                </LineChart>
              </ChartContainer>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Tasks by status</CardTitle>
            <CardDescription>{summary.total} tasks</CardDescription>
          </CardHeader>
          <CardContent>
            <ChartContainer config={statusConfig} className="aspect-auto h-64 w-full">
              <BarChart data={statusData} layout="vertical" margin={{ left: 8, right: 32 }}>
                <XAxis type="number" hide allowDecimals={false} />
                <YAxis
                  type="category"
                  dataKey="status"
                  tickLine={false}
                  axisLine={false}
                  width={84}
                />
                <ChartTooltip cursor={false} content={<ChartTooltipContent hideIndicator />} />
                <Bar dataKey="count" fill="var(--color-count)" radius={[0, 4, 4, 0]} barSize={18} isAnimationActive={false}>
                  <LabelList dataKey="count" position="right" className="fill-foreground" fontSize={12} />
                </Bar>
              </BarChart>
            </ChartContainer>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Employee performance</CardTitle>
          <CardDescription>On time = completed tasks finished by their due date</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          {data.employees.length === 0 ? (
            <p className="text-sm text-muted-foreground">No tasks match the filters.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Employee</TableHead>
                  <TableHead className="text-right">Assigned</TableHead>
                  <TableHead className="text-right">Done</TableHead>
                  <TableHead className="text-right">In progress</TableHead>
                  <TableHead className="text-right">Overdue</TableHead>
                  <TableHead className="w-40">Completion</TableHead>
                  <TableHead className="text-right">On time</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.employees.map((e) => (
                  <TableRow key={e.employeeId ?? "unassigned"}>
                    <TableCell className="font-medium">
                      {e.name}
                      {e.designation && (
                        <span className="ml-1.5 text-xs font-normal text-muted-foreground">{e.designation}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{e.assigned}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.completed}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.inProgress}</TableCell>
                    <TableCell className="text-right tabular-nums">{e.overdue}</TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Progress value={e.completionPct} className="h-1.5" aria-label={`${e.name} completion`} />
                        <span className="w-12 text-right text-xs tabular-nums">{e.completionPct}%</span>
                      </div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {e.onTimePct === null ? "–" : `${e.onTimePct}%`}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Major issues and blockers</CardTitle>
          </CardHeader>
          <CardContent>
            {data.blockers.length === 0 ? (
              <p className="text-sm text-muted-foreground">No blockers.</p>
            ) : (
              <ul className="divide-y text-sm">
                {data.blockers.map((b, i) => (
                  <li key={`${b.key ?? b.title}-${i}`} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {b.key && <span className="mr-1.5 text-muted-foreground">{b.key}</span>}
                        {b.title}
                      </p>
                      <p className="text-xs text-muted-foreground">{b.assignee ?? "Unassigned"}</p>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 text-xs">
                      <AlertTriangle className="size-3.5" style={{ color: STATUS_COLORS.critical }} aria-hidden />
                      {b.reason}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Due in the next 7 days</CardTitle>
          </CardHeader>
          <CardContent>
            {data.upcoming.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing due this week.</p>
            ) : (
              <ul className="divide-y text-sm">
                {data.upcoming.map((t) => (
                  <li key={t.id} className="flex items-start justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate font-medium">
                        {t.key && <span className="mr-1.5 text-muted-foreground">{t.key}</span>}
                        {t.title}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {t.assignee ?? "Unassigned"} · <PriorityBadge priority={t.priority} />
                      </p>
                    </div>
                    <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
                      <CalendarClock className="size-3.5" aria-hidden />
                      {formatDay(t.dueDate)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
