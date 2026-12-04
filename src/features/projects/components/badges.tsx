import {
  AlertTriangle,
  CheckCircle2,
  CircleDashed,
  CloudOff,
  Loader2,
  OctagonAlert,
  RefreshCw,
  XCircle,
  type LucideIcon,
} from "lucide-react";

import type {
  JiraSyncStatus,
  ProjectStatus,
  TaskPriority,
  TaskStatus,
} from "@/generated/prisma/client";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

import {
  HEALTH_LABELS,
  PROJECT_STATUS_LABELS,
  SYNC_STATUS_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
} from "../data/constants";
import type { HealthStatus } from "../lib/metrics";

/** Status colours are reserved for state and always paired with icon + label. */
export const STATUS_COLORS = {
  good: "#0ca30c",
  warning: "#c98500",
  serious: "#ec835a",
  critical: "#d03b3b",
  neutral: "#6b7280",
} as const;

const HEALTH_STYLE: Record<HealthStatus, { color: string; icon: LucideIcon }> = {
  ON_TRACK: { color: STATUS_COLORS.good, icon: CheckCircle2 },
  AT_RISK: { color: STATUS_COLORS.warning, icon: AlertTriangle },
  OFF_TRACK: { color: STATUS_COLORS.critical, icon: OctagonAlert },
  NOT_STARTED: { color: STATUS_COLORS.neutral, icon: CircleDashed },
};

export function HealthBadge({ status, className }: { status: HealthStatus; className?: string }) {
  const { color, icon: Icon } = HEALTH_STYLE[status];
  return (
    <Badge variant="outline" className={cn("gap-1 font-medium", className)}>
      <Icon className="size-3.5" style={{ color }} aria-hidden />
      {HEALTH_LABELS[status]}
    </Badge>
  );
}

const TASK_STATUS_DOT: Record<TaskStatus, string> = {
  TODO: "bg-muted-foreground/40",
  IN_PROGRESS: "bg-[#2a78d6]",
  IN_REVIEW: "bg-[#6250d6]",
  BLOCKED: "bg-[#d03b3b]",
  DONE: "bg-[#0ca30c]",
};

export function TaskStatusBadge({ status }: { status: TaskStatus }) {
  return (
    <Badge variant="outline" className="gap-1.5 font-normal">
      <span className={cn("size-2 rounded-full", TASK_STATUS_DOT[status])} aria-hidden />
      {TASK_STATUS_LABELS[status]}
    </Badge>
  );
}

export function PriorityBadge({ priority }: { priority: TaskPriority }) {
  const high = priority === "HIGH" || priority === "HIGHEST";
  return (
    <span
      className={cn(
        "text-xs",
        high ? "font-semibold text-foreground" : "text-muted-foreground",
      )}
    >
      {high && <span aria-hidden>▲ </span>}
      {TASK_PRIORITY_LABELS[priority]}
    </span>
  );
}

const SYNC_STYLE: Record<JiraSyncStatus, { icon: LucideIcon; color: string; spin?: boolean }> = {
  LOCAL_ONLY: { icon: CloudOff, color: STATUS_COLORS.neutral },
  PENDING: { icon: Loader2, color: STATUS_COLORS.neutral, spin: true },
  SYNCED: { icon: CheckCircle2, color: STATUS_COLORS.good },
  FAILED: { icon: XCircle, color: STATUS_COLORS.critical },
  DETACHED: { icon: RefreshCw, color: STATUS_COLORS.warning },
};

export function SyncBadge({ status, error }: { status: JiraSyncStatus; error?: string | null }) {
  const { icon: Icon, color, spin } = SYNC_STYLE[status];
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={error ?? undefined}>
      <Icon className={cn("size-3.5", spin && "animate-spin")} style={{ color }} aria-hidden />
      {SYNC_STATUS_LABELS[status]}
    </span>
  );
}

export function ProjectStatusBadge({ status }: { status: ProjectStatus }) {
  return (
    <Badge variant={status === "CLOSED" ? "secondary" : "outline"} className="font-normal">
      {PROJECT_STATUS_LABELS[status]}
    </Badge>
  );
}
