import "server-only";

import PDFDocument from "pdfkit";

import {
  APPROVAL_ROLE_LABELS,
  HEALTH_LABELS,
  PROJECT_STATUS_LABELS,
  TASK_PRIORITY_LABELS,
  TASK_STATUS_LABELS,
  TASK_TYPE_LABELS,
} from "@/features/projects/data/constants";
import type { EmployeeStat } from "@/features/projects/lib/metrics";
import type {
  ClosureReportData,
  PeriodicReportData,
  TaskRef,
} from "@/features/projects/lib/report-builders";

// ---------------------------------------------------------------------------
// Layout primitives
// ---------------------------------------------------------------------------

const COLORS = {
  ink: "#111827",
  muted: "#6b7280",
  rule: "#e5e7eb",
  band: "#f3f4f6",
  accent: "#1570ef",
  good: "#0ca30c",
  warning: "#b7791f",
  critical: "#d03b3b",
};

const MARGIN = 50;

type Doc = PDFKit.PDFDocument;

/**
 * The built-in PDF fonts only cover Latin-1. Normalise typography and drop
 * anything else so titles with emoji or other scripts cannot corrupt output.
 */
function clean(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "-";
  return String(value)
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/…/g, "...")
    .normalize("NFKD")
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, "");
}

function formatDate(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "-";
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(new Date(iso));
}

/** Due dates are calendar days stored at 00:00 UTC; never shift them. */
function formatDay(day: string | null | undefined): string {
  return day ? formatDate(`${day.slice(0, 10)}T12:00:00.000Z`, "UTC") : "-";
}

function pageWidth(doc: Doc) {
  return doc.page.width - MARGIN * 2;
}

function bottomLimit(doc: Doc) {
  return doc.page.height - MARGIN - 20;
}

function ensureSpace(doc: Doc, height: number) {
  if (doc.y + height > bottomLimit(doc)) doc.addPage();
}

function heading(doc: Doc, text: string) {
  ensureSpace(doc, 60);
  doc.moveDown(0.8);
  doc.font("Helvetica-Bold").fontSize(13).fillColor(COLORS.ink).text(clean(text), MARGIN);
  const y = doc.y + 3;
  doc.moveTo(MARGIN, y).lineTo(MARGIN + pageWidth(doc), y).lineWidth(0.75).strokeColor(COLORS.rule).stroke();
  doc.y = y + 8;
}

function paragraph(doc: Doc, text: string | null | undefined, { muted = false } = {}) {
  doc
    .font("Helvetica")
    .fontSize(10)
    .fillColor(muted ? COLORS.muted : COLORS.ink)
    .text(clean(text ?? "Not provided."), MARGIN, doc.y, { width: pageWidth(doc), lineGap: 2 });
  doc.moveDown(0.4);
}

function keyValueGrid(
  doc: Doc,
  rows: Array<[string, string]>,
  columns = 2,
  { left = MARGIN, width = pageWidth(doc) }: { left?: number; width?: number } = {},
) {
  const colWidth = width / columns;
  for (let i = 0; i < rows.length; i += columns) {
    const slice = rows.slice(i, i + columns);
    const heights = slice.map(([, v]) =>
      doc.font("Helvetica").fontSize(10).heightOfString(clean(v), { width: colWidth - 12 }),
    );
    const rowHeight = Math.max(...heights) + 16;
    ensureSpace(doc, rowHeight);
    const y = doc.y;
    slice.forEach(([label, value], j) => {
      const x = left + j * colWidth;
      doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted).text(clean(label).toUpperCase(), x, y, { width: colWidth - 12 });
      doc.font("Helvetica").fontSize(10).fillColor(COLORS.ink).text(clean(value), x, y + 11, { width: colWidth - 12 });
    });
    doc.y = y + rowHeight;
  }
}

interface Column {
  header: string;
  width: number; // fraction of page width
  align?: "left" | "right" | "center";
}

function table(doc: Doc, columns: Column[], rows: string[][], { emptyText = "None." } = {}) {
  const total = pageWidth(doc);
  const widths = columns.map((c) => c.width * total);
  const pad = 5;

  const drawHeader = () => {
    const y = doc.y;
    doc.font("Helvetica-Bold").fontSize(8.5);
    const headerHeight =
      Math.max(...columns.map((c, i) => doc.heightOfString(clean(c.header), { width: widths[i] - pad * 2 }))) + 9;
    doc.rect(MARGIN, y, total, headerHeight).fill(COLORS.band);
    let x = MARGIN;
    columns.forEach((c, i) => {
      doc.font("Helvetica-Bold").fontSize(8.5).fillColor(COLORS.muted)
        .text(clean(c.header), x + pad, y + 5, { width: widths[i] - pad * 2, align: c.align ?? "left" });
      x += widths[i];
    });
    doc.y = y + headerHeight;
  };

  if (rows.length === 0) {
    paragraph(doc, emptyText, { muted: true });
    return;
  }

  ensureSpace(doc, 40);
  drawHeader();

  for (const row of rows) {
    doc.font("Helvetica").fontSize(9);
    const height =
      Math.max(...row.map((cell, i) => doc.heightOfString(clean(cell), { width: widths[i] - pad * 2 }))) + pad * 2;
    if (doc.y + height > bottomLimit(doc)) {
      doc.addPage();
      drawHeader();
    }
    const y = doc.y;
    let x = MARGIN;
    row.forEach((cell, i) => {
      doc.font("Helvetica").fontSize(9).fillColor(COLORS.ink)
        .text(clean(cell), x + pad, y + pad, { width: widths[i] - pad * 2, align: columns[i].align ?? "left" });
      x += widths[i];
    });
    doc.moveTo(MARGIN, y + height).lineTo(MARGIN + total, y + height).lineWidth(0.5).strokeColor(COLORS.rule).stroke();
    doc.y = y + height;
  }
  doc.moveDown(0.6);
}

function statTiles(doc: Doc, stats: Array<[string, string]>) {
  const perRow = 4;
  const gap = 8;
  const width = (pageWidth(doc) - gap * (perRow - 1)) / perRow;
  for (let i = 0; i < stats.length; i += perRow) {
    ensureSpace(doc, 54);
    const y = doc.y;
    stats.slice(i, i + perRow).forEach(([label, value], j) => {
      const x = MARGIN + j * (width + gap);
      doc.roundedRect(x, y, width, 46, 4).lineWidth(0.75).strokeColor(COLORS.rule).stroke();
      doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted).text(clean(label).toUpperCase(), x + 8, y + 8, { width: width - 16 });
      doc.font("Helvetica-Bold").fontSize(16).fillColor(COLORS.ink).text(clean(value), x + 8, y + 21, { width: width - 16 });
    });
    doc.y = y + 54;
  }
}

function healthLine(doc: Doc, health: { status: keyof typeof HEALTH_LABELS; reasons: string[]; expectedPct: number; actualPct: number }) {
  const color =
    health.status === "ON_TRACK" ? COLORS.good : health.status === "AT_RISK" ? COLORS.warning : health.status === "OFF_TRACK" ? COLORS.critical : COLORS.muted;
  ensureSpace(doc, 40);
  const y = doc.y;
  doc.circle(MARGIN + 5, y + 6, 4.5).fill(color);
  doc.font("Helvetica-Bold").fontSize(11).fillColor(COLORS.ink)
    .text(`Project health: ${HEALTH_LABELS[health.status]}`, MARGIN + 16, y);
  doc.font("Helvetica").fontSize(9).fillColor(COLORS.muted)
    .text(`${health.actualPct}% of tasks complete vs ${health.expectedPct}% of schedule elapsed`, MARGIN + 16);
  doc.moveDown(0.3);
  for (const reason of health.reasons) {
    doc.font("Helvetica").fontSize(9.5).fillColor(COLORS.ink).text(`- ${clean(reason)}`, MARGIN + 16, doc.y, { width: pageWidth(doc) - 16 });
  }
  doc.moveDown(0.4);
}

function employeeTable(doc: Doc, rows: EmployeeStat[], { periodColumn = false } = {}) {
  table(
    doc,
    [
      { header: "Employee", width: periodColumn ? 0.28 : 0.34 },
      { header: "Assigned", width: 0.11, align: "right" },
      { header: "Done", width: 0.1, align: "right" },
      ...(periodColumn ? [{ header: "In period", width: 0.13, align: "right" as const }] : []),
      { header: "Overdue", width: 0.11, align: "right" },
      { header: "Completion", width: 0.14, align: "right" },
      { header: "On time", width: periodColumn ? 0.13 : 0.2, align: "right" },
    ],
    rows.map((r) => [
      r.designation ? `${r.name} (${r.designation})` : r.name,
      String(r.assigned),
      String(r.completed),
      ...(periodColumn ? [String(r.completedInPeriod)] : []),
      String(r.overdue),
      `${r.completionPct}%`,
      r.onTimePct === null ? "-" : `${r.onTimePct}%`,
    ]),
    { emptyText: "No tasks assigned." },
  );
}

function taskTable(
  doc: Doc,
  tasks: TaskRef[],
  variant: "completed" | "open",
  timeZone: string,
  emptyText: string,
) {
  const columns: Column[] =
    variant === "open"
      ? [
          { header: "Key", width: 0.11 },
          { header: "Title", width: 0.33 },
          { header: "Status", width: 0.13 },
          { header: "Priority", width: 0.11 },
          { header: "Owner", width: 0.17 },
          { header: "Due", width: 0.15 },
        ]
      : [
          { header: "Key", width: 0.11 },
          { header: "Title", width: 0.4 },
          { header: "Type", width: 0.1 },
          { header: "Priority", width: 0.11 },
          { header: "Owner", width: 0.15 },
          { header: "Completed", width: 0.13 },
        ];
  table(
    doc,
    columns,
    tasks.map((t) => [
      t.key ?? "-",
      t.title,
      variant === "open" ? TASK_STATUS_LABELS[t.status] : TASK_TYPE_LABELS[t.type],
      TASK_PRIORITY_LABELS[t.priority],
      t.assignee ?? "Unassigned",
      variant === "open"
        ? `${formatDay(t.dueDate)}${t.overdue ? " (overdue)" : ""}`
        : formatDate(t.completedAt, timeZone),
    ]),
    { emptyText },
  );
}

function titleBlock(doc: Doc, title: string, subtitle: string, badge: string, badgeColor: string) {
  doc.rect(0, 0, doc.page.width, 96).fill(COLORS.band);
  doc.font("Helvetica-Bold").fontSize(20).fillColor(COLORS.ink).text(clean(title), MARGIN, 30, { width: pageWidth(doc) - 90 });
  doc.font("Helvetica").fontSize(10).fillColor(COLORS.muted).text(clean(subtitle), MARGIN, doc.y + 2, { width: pageWidth(doc) - 90 });
  const badgeWidth = 74;
  doc.roundedRect(doc.page.width - MARGIN - badgeWidth, 34, badgeWidth, 22, 11).fill(badgeColor);
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff").text(badge, doc.page.width - MARGIN - badgeWidth, 41, { width: badgeWidth, align: "center" });
  doc.y = 116;
}

function finalize(doc: Doc, footerLeft: string, watermark?: string): Promise<Buffer> {
  const chunks: Buffer[] = [];
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i += 1) {
    doc.switchToPage(i);
    // Writing inside the bottom margin would otherwise add a page
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    if (watermark) {
      doc.save();
      doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
      doc.font("Helvetica-Bold").fontSize(110).fillColor(COLORS.muted).fillOpacity(0.08)
        .text(watermark, 0, doc.page.height / 2 - 60, { width: doc.page.width, align: "center", lineBreak: false });
      doc.restore();
      doc.fillOpacity(1);
    }
    const y = doc.page.height - MARGIN + 10;
    doc.font("Helvetica").fontSize(8).fillColor(COLORS.muted)
      .text(clean(footerLeft), MARGIN, y, { width: pageWidth(doc) / 2, lineBreak: false })
      .text(`Page ${i - range.start + 1} of ${range.count}`, MARGIN + pageWidth(doc) / 2, y, {
        width: pageWidth(doc) / 2,
        align: "right",
        lineBreak: false,
      });
    doc.page.margins.bottom = bottom;
  }

  doc.end();
  return done;
}

function newDoc(title: string): Doc {
  return new PDFDocument({
    size: "A4",
    margins: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: clean(title), Author: "Resonance", Creator: "Resonance project monitoring" },
  });
}

// ---------------------------------------------------------------------------
// Closure report
// ---------------------------------------------------------------------------

export async function renderClosureReportPdf(report: ClosureReportData, timeZone: string): Promise<Buffer> {
  const p = report.project;
  const s = report.summary;
  const doc = newDoc(`Project Closure Report - ${p.name}`);

  titleBlock(
    doc,
    "Project Closure Report",
    `${p.name}${p.code ? ` (${p.code})` : ""}  |  Generated ${formatDate(report.generatedAt, timeZone)}`,
    report.isFinal ? "FINAL" : "DRAFT",
    report.isFinal ? COLORS.good : COLORS.warning,
  );

  heading(doc, "1. Project details");
  keyValueGrid(doc, [
    ["Project", p.name],
    ["Project code", p.code ?? "-"],
    ["Client", p.clientName ?? "-"],
    ["Project manager", p.managerName ?? "-"],
    ["Jira project", p.jiraProjectKey ?? "Not linked"],
    ["Status", PROJECT_STATUS_LABELS[p.status]],
    ["Planned start", formatDate(report.timeline.plannedStart, timeZone)],
    ["Planned end", formatDate(report.timeline.plannedEnd, timeZone)],
    ["Actual end", formatDate(report.timeline.actualEnd, timeZone)],
    [
      "Duration",
      report.timeline.actualDays === null
        ? `${report.timeline.plannedDays} days planned`
        : `${report.timeline.actualDays} days actual vs ${report.timeline.plannedDays} planned (${report.timeline.varianceDays! > 0 ? "+" : ""}${report.timeline.varianceDays} days)`,
    ],
  ]);
  if (p.description) paragraph(doc, p.description);

  heading(doc, "2. Project objectives");
  paragraph(doc, p.objectives);

  heading(doc, "3. Task completion statistics");
  statTiles(doc, [
    ["Total tasks", String(s.total)],
    ["Completed", String(s.completed)],
    ["In progress", String(s.inProgress)],
    ["Pending", String(s.pending)],
    ["Overdue", String(s.overdue)],
    ["Blocked", String(s.blocked)],
    ["High priority open", String(s.highPriorityOpen)],
    ["Completion", `${s.completionPct}%`],
  ]);
  healthLine(doc, report.health);

  heading(doc, "4. Employee performance");
  employeeTable(doc, report.employees);

  heading(doc, "5. Completed deliverables");
  taskTable(doc, report.deliverables, "completed", timeZone, "No deliverables have been completed.");

  heading(doc, "6. Bugs and resolved issues");
  paragraph(doc, `${report.bugs.total} bug(s) logged: ${report.bugs.resolved} resolved, ${report.bugs.open} open.`);
  taskTable(doc, report.bugs.resolvedList, "completed", timeZone, "No resolved bugs.");

  heading(doc, "7. Pending issues and risks");
  table(
    doc,
    [
      { header: "Severity", width: 0.14 },
      { header: "Risk", width: 0.26 },
      { header: "Detail", width: 0.6 },
    ],
    report.risks.map((r) => [r.severity, r.title, r.detail]),
    { emptyText: "No open risks identified." },
  );
  taskTable(doc, report.pendingIssues, "open", timeZone, "No pending issues - all tasks are complete.");

  heading(doc, "8. Final project outcome");
  paragraph(doc, p.finalOutcome);
  if (p.lessonsLearned) {
    doc.font("Helvetica-Bold").fontSize(10).fillColor(COLORS.ink).text("Lessons learned", MARGIN);
    doc.moveDown(0.2);
    paragraph(doc, p.lessonsLearned);
  }

  // Keep the heading together with the first approval box
  ensureSpace(doc, 190);
  heading(doc, "9. Approvals");
  for (const role of ["PROJECT_MANAGER", "CLIENT"] as const) {
    const approval = report.approvals.find((a) => a.role === role);
    ensureSpace(doc, 120);
    const y = doc.y;
    const width = pageWidth(doc);
    doc.roundedRect(MARGIN, y, width, 104, 4).lineWidth(0.75).strokeColor(COLORS.rule).stroke();
    doc.font("Helvetica-Bold").fontSize(11).fillColor(COLORS.ink).text(`${APPROVAL_ROLE_LABELS[role]} approval`, MARGIN + 12, y + 10);

    if (!approval) {
      doc.font("Helvetica").fontSize(10).fillColor(COLORS.muted).text("Pending - not yet recorded.", MARGIN + 12, y + 30);
    } else {
      const decisionColor = approval.decision === "APPROVED" ? COLORS.good : COLORS.critical;
      doc.font("Helvetica-Bold").fontSize(10).fillColor(decisionColor).text(approval.decision, MARGIN + width - 112, y + 10, { width: 100, align: "right" });
      doc.y = y + 30;
      keyValueGrid(
        doc,
        [
          ["Name", approval.approverName],
          ["Title", approval.approverTitle ?? "-"],
          ["Email", approval.approverEmail ?? "-"],
          ["Date", formatDate(approval.decidedAt, timeZone)],
        ],
        4,
        { left: MARGIN + 12, width: width - 24 },
      );
      doc.font("Helvetica").fontSize(9).fillColor(COLORS.muted).text(
        clean(`Comments: ${approval.comments ?? "-"}   |   Recorded by ${approval.recordedByName ?? "a team member"}`),
        MARGIN + 12,
        doc.y - 4,
        { width: width - 24, height: 24, ellipsis: true },
      );
    }
    doc.y = y + 116;
  }

  return finalize(doc, `${p.name} - Project Closure Report`, report.isFinal ? undefined : "DRAFT");
}

// ---------------------------------------------------------------------------
// Daily / weekly report
// ---------------------------------------------------------------------------

export async function renderPeriodicReportPdf(report: PeriodicReportData): Promise<Buffer> {
  const tz = report.timezone;
  const s = report.summary;
  const label = report.type === "DAILY" ? "Daily" : "Weekly";
  const periodLabel =
    report.type === "DAILY"
      ? formatDate(report.periodStart, tz)
      : `${formatDate(report.periodStart, tz)} - ${formatDate(new Date(new Date(report.periodEnd).getTime() - 1).toISOString(), tz)}`;

  const doc = newDoc(`${label} report - ${report.project.name}`);
  titleBlock(
    doc,
    `${label} Project Report`,
    `${report.project.name}  |  ${periodLabel}  |  ${tz}`,
    label.toUpperCase(),
    COLORS.accent,
  );

  heading(doc, "Project progress");
  statTiles(doc, [
    ["Completion", `${s.completionPct}%`],
    ["Completed in period", String(report.progress.completedInPeriod)],
    ["Created in period", String(report.progress.createdInPeriod)],
    ["Total tasks", String(s.total)],
    ["In progress", String(s.inProgress)],
    ["Pending", String(s.pending)],
    ["Overdue", String(s.overdue)],
    ["High priority open", String(s.highPriorityOpen)],
  ]);
  healthLine(doc, report.health);

  heading(doc, "Tasks completed");
  taskTable(doc, report.completedInPeriod, "completed", tz, "No tasks were completed in this period.");

  heading(doc, "Overdue tasks");
  taskTable(doc, report.overdue, "open", tz, "No overdue tasks.");

  heading(doc, "Major issues and blockers");
  table(
    doc,
    [
      { header: "Key", width: 0.11 },
      { header: "Title", width: 0.39 },
      { header: "Reason", width: 0.25 },
      { header: "Owner", width: 0.25 },
    ],
    report.blockers.map((b) => [b.key ?? "-", b.title, b.reason, b.assignee ?? "Unassigned"]),
    { emptyText: "No blockers." },
  );

  heading(doc, "Employee-wise performance");
  employeeTable(doc, report.employees, { periodColumn: true });

  heading(doc, "Pending tasks (most urgent first)");
  taskTable(doc, report.pending, "open", tz, "No pending tasks.");

  return finalize(doc, `${report.project.name} - ${label} report (${periodLabel})`);
}
