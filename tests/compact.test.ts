import { expect, test } from "claude-code/testing";
import { body, cap, done, isRecap, parse, plain, recap, split } from "../hooks/ladder.ts";
import {
  causeOf,
  cutAt,
  fileNote,
  inPi,
  ladderOn,
  plan,
  readPath,
  STUB,
  shape,
  tokens,
  told,
} from "../hooks/register.tsx";

// shape, sure of a result
const folded = (...a: Parameters<typeof shape>) => {
  const r = shape(...a);
  if (!r) throw new Error("no fold");
  return r;
};

let n = 0;
const m = (role: "user" | "assistant", text: string, results = 0) => ({
  role,
  text,
  toolUses: [],
  handle: `h${n++}`,
  ...(results
    ? {
        toolResults: Array.from({ length: results }, () => ({
          tool_use_id: "x",
          text: "r".repeat(350),
          isError: false,
        })),
      }
    : {}),
});

test("the tail is the most that fits, cut at a prompt the user typed", async () => {
  // Sizes in tokens: 1000, 1000, 2, 20, 100, 20.
  const ms = [
    m("user", "a".repeat(3500)),
    m("assistant", "b".repeat(3500)),
    m("user", "next ask"),
    m("assistant", "c".repeat(70)),
    m("user", "", 1),
    m("assistant", "d".repeat(70)),
  ];
  expect(tokens(ms[4] as never)).toBe(100);
  expect(cutAt(ms as never, 500)).toBe(2);
  // The room ends inside the turn: no prompt to cut at, nothing word for word.
  expect(cutAt(ms as never, 50)).toBe(6);
});

test("the recap leaves the messages; the newest originals stay in the budget", async () => {
  const ms = [
    m("user", "a".repeat(3500)),
    m("assistant", "b".repeat(3500)),
    m("user", "next ask"),
    m("assistant", "c".repeat(70)),
  ];
  const summary = { role: "user" as const, text: "s".repeat(700), toolUses: [], handle: "new" };
  // 200 tokens of summary, 300 of room: the tail from 'next ask'.
  const out = shape(ms as never, [summary] as never, "d", "d/f.md", 500);
  expect(out?.messages.map((x) => x.handle)).toEqual([ms[2]?.handle, ms[3]?.handle]);
  expect(out?.messages.some((x) => isRecap(x as never))).toBe(false);
  expect(isRecap({ role: "user", text: out?.recap })).toBe(true);
  expect(out?.recap).toMatch(/\[This fold: d\/f\.md\]$/);
  // A message the engine kept stays, even past the budget. The API needs a user message first: a stub.
  const kept = shape(ms as never, [summary, ms[1], ms[2], ms[3]] as never, "d", "d/f.md", 300);
  expect(kept?.messages.map((x) => x.handle)).toEqual([
    undefined,
    ms[1]?.handle,
    ms[2]?.handle,
    ms[3]?.handle,
  ]);
  expect(kept?.messages[0]?.text).toBe(STUB);
  // The stub is no prompt the user typed: a later fold never cuts there.
  expect(cutAt([m("assistant", "x"), m("user", STUB), m("assistant", "y")] as never, 500)).toBe(3);
  // Nothing fits the room: the stub alone.
  expect(
    shape(ms as never, [summary] as never, "d", "d/f.md", 100)?.messages.map((x) => x.text),
  ).toEqual([STUB]);
  // No handles: the engine's result as it is.
  expect(
    shape(ms as never, [{ ...summary, handle: undefined }] as never, "d", "d/f.md", 500),
  ).toBeUndefined();
});

test("the engine's wrapper prose goes; its reminders and the summary stay", () => {
  const b = body(
    "This session is being continued from a previous conversation.\n\n<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nSummary:\nRULES:\n- no env\nNOW:\nx\nDONE:\n- a\nEND\n\nIf you need specific details from before compaction, read it.\nContinue the conversation from where it left off without asking the user any further questions.",
  );
  expect(b.summary).toBe("RULES:\n- no env\nNOW:\nx\nDONE:\n- a");
  expect(b.reminders).toMatch(/tools-used-before-summary/);
  expect(
    body("Summary:\nfree words\nContinue the conversation from where it left off.").summary,
  ).toBe("free words");
});

test("the summarizer is told the focus after what was asked", () => {
  expect(told("the plan")).toMatch(
    /^the plan\n\nThis overrides the section list above\. Write a recap/,
  );
  expect(told()).toMatch(/at most 500\./);
  expect(told()).not.toMatch(/KEYS/);
  expect(told()).toMatch(/^DONE:$/m);
  // The earlier recap is in the system prompt, which the summarizer may not see: it goes in the instructions.
  expect(told(undefined, "[Recap of this session x]\nRULES:\n- r")).toMatch(
    /The earlier recap, from the system prompt \(not in the messages\):\n\[Recap of this session x\]\nRULES:\n- r$/,
  );
  expect(told("a")).not.toMatch(/earlier recap, from/);
});

const INDEX = (now: string, did: string) =>
  `This session is being continued.\n\nSummary:\nRULES:\n- never print env files\nNOW:\n${now}\nDONE:\n- ${did}\nEND\n\nContinue the conversation from where it left off.`;

test("the ladder: one recap; Rules, Now, Done of the newest fold, then each earlier fold's Done", async () => {
  // Fold 1: a plain conversation.
  const one = [
    m("user", "first ask"),
    m("assistant", "a".repeat(3500)),
    m("user", "second ask"),
    m("assistant", "ok"),
  ];
  const s1 = {
    role: "user" as const,
    text: INDEX("doing alpha", "alpha.ts"),
    toolUses: [],
    handle: "S1",
  };
  const after1 = folded(one as never, [s1] as never, "/h/p", "/h/p/1.md", 400);
  expect(after1.messages.map((x) => x.handle)).toEqual([one[2]?.handle, one[3]?.handle]);
  expect(after1.recap).toBe(
    "[Recap of this session before this point, written at compaction, not typed by the user; the USER LEDGER quotes the user. Pick up at NOW and do not mention this recap. Full text of each fold: Read or Grep /h/p.]\nRULES:\n- never print env files\nNOW:\ndoing alpha\nDONE:\n- alpha.ts\n[This fold: /h/p/1.md]",
  );
  expect(plan(one as never, [s1] as never, 400)?.body.map((x) => x.handle)).toEqual([
    one[0]?.handle,
    one[1]?.handle,
  ]);

  // Fold 2: the engine hands every message back with a handle; the recap comes from state.
  const two = [
    ...after1.messages.map((x, i) => ({ ...x, handle: `t${i}` })),
    m("assistant", "b".repeat(3500)),
    m("user", "third ask"),
    m("assistant", "fine"),
  ];
  const s2 = {
    role: "user" as const,
    text: INDEX("doing beta", "beta.ts"),
    toolUses: [],
    handle: "S2",
  };
  const after2 = folded(two as never, [s2] as never, "/h/p", "/h/p/2.md", 400, true, after1.recap);
  expect(after2.messages.filter((x) => isRecap(x as never))).toHaveLength(0);
  expect(after2.recap).toMatch(
    /NOW:\ndoing beta\nDONE:\n- beta\.ts\n\[This fold: \/h\/p\/2\.md\]\n\[Earlier folds, oldest first\]\n\[Fold\]\nDONE:\n- alpha\.ts$/,
  );
  // Now and Rules roll: only the newest summary has them.
  expect(after2.recap).not.toMatch(/doing alpha/);
  // The body of fold 2: the old tail and the new work.
  expect(plan(two as never, [s2] as never, 400, true, after1.recap)?.body[0]?.text).toBe(
    "second ask",
  );
  // A session from before 0.87.0 holds its recap as a message: that message wins and leaves.
  const old = folded(
    [{ role: "user", text: after1.recap, toolUses: [], handle: "r0" }, ...two] as never,
    [s2] as never,
    "/h/p",
    "/h/p/2.md",
    400,
  );
  expect(old.recap).toBe(after2.recap);
  expect(old.messages.some((x) => x.handle === "r0")).toBe(false);

  // Fold 3: fold 1 stays word for word.
  const three = [
    ...after2.messages.map((x, i) => ({ ...x, handle: `u${i}` })),
    m("assistant", "c".repeat(3500)),
  ];
  const s3 = {
    role: "user" as const,
    text: INDEX("doing gamma", "gamma.ts"),
    toolUses: [],
    handle: "S3",
  };
  const after3 = folded(
    three as never,
    [s3] as never,
    "/h/p",
    "/h/p/3.md",
    400,
    true,
    after2.recap,
  );
  expect(parse(after3.recap)).toEqual([
    { file: "", done: "DONE:\n- alpha.ts" },
    { file: "", done: "DONE:\n- beta.ts" },
    { file: "/h/p/3.md", done: "DONE:\n- gamma.ts" },
  ]);
});

test("a 0.4.0 session moves over: its parts and index become earlier folds", () => {
  const old = [
    {
      role: "user" as const,
      text: "[Folded parts, oldest first. Full text of each, one file per line. Grep them for any detail.]\n/p/0.md",
      toolUses: [],
    },
    {
      role: "user" as const,
      text: "[Folded part. Full text: /p/1.md]\nDONE:\n- one",
      toolUses: [],
    },
    {
      role: "user" as const,
      text: "This session is being continued.\nNOW:\nx\nDONE:\n- two\nKEYS:\n- k\n\nContinue.",
      toolUses: [],
    },
    {
      role: "user" as const,
      text: "[Full text of the work under DONE above: /p/2.md. Read it, or Grep /p, for any detail of earlier work.]",
      toolUses: [],
    },
    m("user", "ask"),
  ];
  const s = split(old as never);
  expect(s.parts).toEqual([
    { file: "/p/0.md", done: "" },
    { file: "/p/1.md", done: "DONE:\n- one" },
    { file: "/p/2.md", done: "DONE:\n- two\nKEYS:\n- k" },
  ]);
  expect(s.after.map((x) => x.text)).toEqual(["ask"]);
  expect(done("just words")).toBe("just words");
  expect(
    split([m("user", "This session is being continued. Summary: stuff"), m("user", "ask")] as never)
      .after,
  ).toHaveLength(2);
});

test("over the cap the oldest parts lose their lines; no part is summarized", () => {
  const parts = Array.from({ length: 9 }, (_, i) => ({
    file: `/p/${i}.md`,
    done: `DONE:\n- d${i}`,
  }));
  const out = cap(parts);
  expect(out.filter((p) => p.done)).toHaveLength(4);
  expect(out[0]).toEqual({ file: "/p/0.md", done: "" });
  expect(out[5]).toEqual(parts[5]);
  expect(cap(parts.slice(0, 8)).filter((p) => p.done)).toHaveLength(8);
  // over the token cap
  expect(cap(parts.slice(0, 2), 8, 5).filter((p) => p.done)).toHaveLength(1);
});

test("a part file reads as plain text", () => {
  const text = plain([
    { role: "assistant", text: "look", toolUses: [{ tool: "Bash", input: { command: "ls" } }] },
    { role: "user", text: "", toolResults: [{ text: "a.txt" }] },
  ]);
  expect(text).toBe(
    '## assistant\nlook\n[tool Bash] {"command":"ls"}\n\n## user\n[tool result]\na.txt',
  );
});

test("inside pi's Claude Code child the plugin stands down", () => {
  expect([inPi(undefined), inPi(""), inPi("true"), inPi("1"), inPi("0"), inPi(" false ")]).toEqual([
    false,
    false,
    true,
    true,
    false,
    false,
  ]);
});

test("the ladder is a switch: off keeps one recap of this fold, with no parts and no file", async () => {
  expect([
    ladderOn(undefined),
    ladderOn(""),
    ladderOn("on"),
    ladderOn("off"),
    ladderOn("0"),
    ladderOn(" FALSE "),
  ]).toEqual([true, true, true, false, false, false]);
  const ms = [
    m("user", "a".repeat(3500)),
    m("assistant", "b".repeat(3500)),
    m("user", "next ask"),
    m("assistant", "c".repeat(70)),
  ];
  const summary = { role: "user" as const, text: "s".repeat(700), toolUses: [], handle: "new" };
  const out = folded(ms as never, [summary] as never, "d", undefined, 500, false);
  expect(out.messages.map((x) => x.handle)).toEqual([ms[2]?.handle, ms[3]?.handle]);
  expect(out.recap).not.toMatch(/This fold|Earlier|Grep/);
});

test("a file read before the fold comes back as one line", () => {
  const path = readPath(
    'Called the Read tool with the following input: {"file_path":"/a/b \\"c\\".md"}\nResult of calling the Read tool:\n1 x',
  );
  expect(path).toBe('/a/b "c".md');
  expect(fileNote(path as string)).toBe(
    '/a/b "c".md was read before the last compaction. Read it again if you need its text.',
  );
  expect(readPath("some other text")).toBeUndefined();
});

test("earlier folds keep DONE alone: no file names, and a capped fold drops out", () => {
  const r = recap(
    "NOW:\nx\nDONE:\n- c",
    [
      { file: "/p/0.md", done: "" },
      { file: "/p/1.md", done: "DONE:\n- b" },
    ],
    "/p/2.md",
    "/p",
  );
  expect(r.text).toMatch(
    /\[This fold: \/p\/2\.md\]\n\[Earlier folds, oldest first\]\n\[Fold\]\nDONE:\n- b$/,
  );
  expect(r.text).not.toMatch(/\/p\/[01]\.md/);
  // a recap written before 0.85.0 still parses
  expect(
    parse(
      "[Recap of this session before this point]\nDONE:\n- c\n[This fold: /p/2.md]\n[Earlier folds, oldest first]\n[Fold: /p/1.md]\nDONE:\n- b",
    ),
  ).toEqual([
    { file: "/p/1.md", done: "DONE:\n- b" },
    { file: "/p/2.md", done: "DONE:\n- c" },
  ]);
});

test("each fold names its cause; a named stub is still no prompt the user typed", () => {
  expect(causeOf("auto").by).toBe("engine");
  expect(causeOf("manual").by).toBe("user");
  expect(causeOf("plugin", "gate").words).toBe("by the hard gate");
  expect(causeOf("plugin", "done+next").by).toBe("done+next");
  expect(causeOf("plugin").by).toBe("plugin");
  const ms = [m("assistant", "x"), m("assistant", "y")];
  const s = shape(ms as never, [m("user", "sum"), ms[0], ms[1]] as never, "d", "d/f.md", 300, true, undefined, (x) => x, causeOf("auto").words);
  const stub = s?.messages[0]?.text ?? "";
  expect(stub).toBe("[Context compacted by Claude Code's autocompact. The recap is the last section of the system prompt.]");
  expect(cutAt([m("assistant", "x"), m("user", stub), m("assistant", "y")] as never, 500)).toBe(3);
});
