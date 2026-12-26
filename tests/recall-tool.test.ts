import { expect, test } from "claude-code/testing";
import { recallArgv } from "../hooks/recall-tool.ts";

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
test("nothing to find is a reason, not argv", () => {
  expect(typeof recallArgv({ words: "  " }, "s1")).toBe("string");
});
