import { expect, test } from "claude-code/testing";
import { keepAnswers, recallArgv } from "../hooks/recall-tool.ts";

test("words split into terms, the session first", () => {
  expect(recallArgv({ words: " deploy  key " }, "s1")).toEqual(["--session", "s1", "--", "deploy", "key"]);
});
test("regex keeps words as one pattern", () => {
  expect(recallArgv({ words: "blue-\\d", regex: true, limit: 5 }, "s1")).toEqual([
    "--session", "s1", "--regex", "--limit", "5", "--", "blue-\\d",
  ]);
});
test("a word like a flag goes after --, so it is searched and not read as an option", () => {
  expect(recallArgv({ words: "grep -n --limit" }, "s1")).toEqual(["--session", "s1", "--", "grep", "-n", "--limit"]);
});
test("around wins over words, with its source", () => {
  expect(recallArgv({ words: "x", around: "u3", source: "subagent:a1" }, "s1")).toEqual([
    "--session", "s1", "--around", "u3", "--source", "subagent:a1",
  ]);
});
test("a subagent sees nothing of the main session", () => {
  expect(recallArgv({ words: "x" }, "s1", true)).toEqual(["--session", "s1", "--all", "--", "x"]);
});
test("a fold is told each search once, and nothing when there was none", () => {
  const t = keepAnswers([{ words: "jira  comment" }, { words: "jira comment" }, { around: "u3" }, undefined]);
  expect(t.split("\n").filter((l) => l.startsWith("- "))).toEqual(["- jira comment"]);
  expect(keepAnswers([{ around: "u3" }])).toBe("");
});
test("nothing to find is a reason, not argv", () => {
  expect(typeof recallArgv({ words: "  " }, "s1")).toBe("string");
});
