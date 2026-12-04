import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  adfToText,
  idempotencyLabel,
  jiraIssueToTaskFields,
  mapJiraIssueTypeToTask,
  mapJiraPriorityToTask,
  mapJiraStatusToTask,
  mapTaskPriorityToJira,
  parseJiraDate,
  parseJiraDueDate,
  pickTransition,
  resolveIssueType,
  textToAdf,
  toJiraDueDate,
} from "../mappers";
import type { JiraTransition } from "../types";

const status = (name: string, key: "new" | "indeterminate" | "done") => ({
  name,
  statusCategory: { key },
});

describe("dates", () => {
  it("parses Jira timestamps with offsets lacking a colon", () => {
    assert.equal(
      parseJiraDate("2026-11-21T10:15:30.123+0530")?.toISOString(),
      "2026-11-21T04:45:30.123Z",
    );
    assert.equal(parseJiraDate("2026-11-21T10:15:30.000-0800")?.toISOString(), "2026-11-21T18:15:30.000Z");
    assert.equal(parseJiraDate(null), null);
    assert.equal(parseJiraDate("not a date"), null);
  });

  it("round-trips due dates as calendar days", () => {
    const due = parseJiraDueDate("2026-11-30");
    assert.equal(due?.toISOString(), "2026-11-30T00:00:00.000Z");
    assert.equal(toJiraDueDate(due), "2026-11-30");
    assert.equal(parseJiraDueDate("30/11/2026"), null);
    assert.equal(toJiraDueDate(null), null);
  });
});

describe("Atlassian Document Format", () => {
  it("converts text to ADF paragraphs with hard breaks and no empty text nodes", () => {
    const adf = textToAdf("Line one\nLine two\n\nSecond paragraph");
    assert.equal(adf?.type, "doc");
    assert.equal(adf?.content?.length, 2);
    assert.deepEqual(
      adf?.content?.[0].content?.map((n) => n.type),
      ["text", "hardBreak", "text"],
    );
    const blankLine = textToAdf("a\n\nb\n\n\n\nc");
    for (const p of blankLine?.content ?? []) {
      for (const n of p.content ?? []) {
        if (n.type === "text") assert.ok(n.text && n.text.length > 0);
      }
    }
  });

  it("returns null for empty descriptions", () => {
    assert.equal(textToAdf("   "), null);
    assert.equal(textToAdf(null), null);
  });

  it("round-trips plain text", () => {
    const text = "Fix the login bug\nOn Safari only\n\nSteps:\nOpen the page";
    assert.equal(adfToText(textToAdf(text)), text);
  });

  it("flattens rich ADF (lists, mentions, links)", () => {
    const text = adfToText({
      type: "doc",
      version: 1,
      content: [
        { type: "heading", content: [{ type: "text", text: "Scope" }] },
        {
          type: "bulletList",
          content: [
            { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "API" }] }] },
            { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "UI" }] }] },
          ],
        },
        {
          type: "paragraph",
          content: [
            { type: "mention", attrs: { text: "@Asha" } },
            { type: "text", text: " see " },
            { type: "inlineCard", attrs: { url: "https://example.com" } },
          ],
        },
      ],
    });
    assert.match(text, /^Scope\n\n- API/);
    assert.match(text, /- UI/);
    assert.match(text, /@Asha see https:\/\/example\.com$/);
  });
});

describe("status mapping", () => {
  it("maps by status category", () => {
    assert.equal(mapJiraStatusToTask(status("To Do", "new")), "TODO");
    assert.equal(mapJiraStatusToTask(status("In Progress", "indeterminate")), "IN_PROGRESS");
    assert.equal(mapJiraStatusToTask(status("Done", "done")), "DONE");
    assert.equal(mapJiraStatusToTask(undefined), "TODO");
  });

  it("detects review and blocked states by name or label", () => {
    assert.equal(mapJiraStatusToTask(status("In Review", "indeterminate")), "IN_REVIEW");
    assert.equal(mapJiraStatusToTask(status("QA", "indeterminate")), "IN_REVIEW");
    assert.equal(mapJiraStatusToTask(status("Blocked", "indeterminate")), "BLOCKED");
    assert.equal(mapJiraStatusToTask(status("In Progress", "indeterminate"), ["Blocked"]), "BLOCKED");
  });

  it("done always wins over a blocked label", () => {
    assert.equal(mapJiraStatusToTask(status("Done", "done"), ["blocked"]), "DONE");
  });
});

describe("pickTransition", () => {
  const t = (id: string, name: string, key: "new" | "indeterminate" | "done"): JiraTransition => ({
    id,
    name: `to ${name}`,
    to: status(name, key),
  });
  const transitions = [
    t("11", "To Do", "new"),
    t("21", "In Progress", "indeterminate"),
    t("31", "In Review", "indeterminate"),
    t("41", "Done", "done"),
  ];

  it("chooses by category", () => {
    assert.equal(pickTransition(transitions, "TODO")?.id, "11");
    assert.equal(pickTransition(transitions, "DONE")?.id, "41");
  });

  it("prefers a plain in-progress status over review", () => {
    assert.equal(pickTransition([transitions[2], transitions[1]], "IN_PROGRESS")?.id, "21");
  });

  it("prefers a review-named status for IN_REVIEW", () => {
    assert.equal(pickTransition(transitions, "IN_REVIEW")?.id, "31");
  });

  it("falls back to any in-progress status when no named match exists", () => {
    assert.equal(pickTransition(transitions, "BLOCKED")?.id, "21");
    assert.equal(pickTransition([transitions[0], transitions[3]], "IN_PROGRESS"), null);
  });
});

describe("priority and type", () => {
  it("maps priorities both ways", () => {
    assert.equal(mapTaskPriorityToJira("HIGHEST"), "Highest");
    assert.equal(mapJiraPriorityToTask("Highest"), "HIGHEST");
    assert.equal(mapJiraPriorityToTask("High"), "HIGH");
    assert.equal(mapJiraPriorityToTask("Medium"), "MEDIUM");
    assert.equal(mapJiraPriorityToTask("Low"), "LOW");
    assert.equal(mapJiraPriorityToTask("Lowest"), "LOWEST");
    assert.equal(mapJiraPriorityToTask("Blocker"), "HIGHEST");
    assert.equal(mapJiraPriorityToTask(undefined), "MEDIUM");
  });

  it("maps issue types", () => {
    assert.equal(mapJiraIssueTypeToTask("Bug"), "BUG");
    assert.equal(mapJiraIssueTypeToTask("Story"), "STORY");
    assert.equal(mapJiraIssueTypeToTask("Epic"), "EPIC");
    assert.equal(mapJiraIssueTypeToTask("Subtask"), "TASK");
  });

  it("resolves a project's issue type with sensible fallbacks", () => {
    const types = [
      { id: "1", name: "Task" },
      { id: "2", name: "Epic" },
      { id: "3", name: "Subtask", subtask: true },
    ];
    assert.equal(resolveIssueType(types, "BUG")?.id, "1"); // no Bug type -> Task
    assert.equal(resolveIssueType(types, "EPIC")?.id, "2");
    assert.equal(resolveIssueType([{ id: "9", name: "Feature" }], "TASK")?.id, "9");
    assert.equal(resolveIssueType([], "TASK"), null);
  });
});

describe("jiraIssueToTaskFields", () => {
  it("extracts task fields and completion time", () => {
    const fields = jiraIssueToTaskFields({
      id: "10001",
      key: "KAN-1",
      fields: {
        summary: "Ship it",
        description: textToAdf("Details"),
        status: status("Done", "done"),
        priority: { name: "High" },
        issuetype: { id: "1", name: "Story" },
        duedate: "2026-11-30",
        labels: [idempotencyLabel("abc")],
        updated: "2026-11-21T10:00:00.000+0000",
        resolutiondate: "2026-11-20T09:00:00.000+0000",
        created: "2026-11-01T09:00:00.000+0000",
      },
    });
    assert.equal(fields.title, "Ship it");
    assert.equal(fields.description, "Details");
    assert.equal(fields.status, "DONE");
    assert.equal(fields.priority, "HIGH");
    assert.equal(fields.type, "STORY");
    assert.equal(fields.dueDate?.toISOString(), "2026-11-30T00:00:00.000Z");
    assert.equal(fields.completedAt?.toISOString(), "2026-11-20T09:00:00.000Z");
    assert.equal(fields.jiraUpdatedAt?.toISOString(), "2026-11-21T10:00:00.000Z");
  });

  it("has no completion time for open issues", () => {
    const fields = jiraIssueToTaskFields({
      id: "1",
      key: "KAN-2",
      fields: { summary: "Open", status: status("To Do", "new") },
    });
    assert.equal(fields.completedAt, null);
    assert.equal(fields.description, null);
  });
});
