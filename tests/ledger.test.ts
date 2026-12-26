import type { SessionCompacted } from "claude-code";
import { expect, test } from "claude-code/testing";
import { apply, EMPTY, forPrompt, ops, render, seed } from "../hooks/ledger.ts";

const SUMMARY = `LEDGER:
+ rule: "use pnpm, never npm"
- + ask: “fix the flaky login test”
+ decision: "go with the virtual list"
+ rule: "always write tests first"
NOW:
login test
DONE:
- a1b2c3d retry on 429`;
const SAID = [
  "Rules: use pnpm, never npm. And  fix the flaky\nlogin test please.",
  "ok, go with the virtual list",
];

test("the summarizer's changes parse out; the rest of the summary stays", () => {
  const o = ops(SUMMARY);
  expect(o.ops).toEqual([
    { add: "rule", quote: "use pnpm, never npm" },
    { add: "ask", quote: "fix the flaky login test" },
    { add: "decision", quote: "go with the virtual list" },
    { add: "rule", quote: "always write tests first" },
  ]);
  expect(o.rest).toBe("NOW:\nlogin test\nDONE:\n- a1b2c3d retry on 429");
  expect(ops("NOW:\nx").ops).toEqual([]);
  expect(ops("LEDGER:\nnone\nNOW:\nx")).toEqual({ ops: [], rest: "NOW:\nx" });
});

test("a note after the closing quote does not lose the line", () => {
  expect(ops('LEDGER:\n+ rule: "use pnpm".\n+ rule: "say "no" first" (from the start)\nNOW:\nx').ops).toEqual([
    { add: "rule", quote: "use pnpm" },
    { add: "rule", quote: 'say "no" first' },
  ]);
});

test("only the user's own words go in; a quote the user never typed is left out", () => {
  const a = apply(EMPTY, ops(SUMMARY).ops, SAID);
  expect(a.ledger.entries).toEqual([
    { id: "U1", kind: "rule", quote: "use pnpm, never npm" },
    { id: "U2", kind: "ask", quote: "fix the flaky login test" },
    { id: "U3", kind: "decision", quote: "go with the virtual list" },
  ]);
  expect(a.notes).toEqual(["- ledger: 1 quote(s) not found in the user's messages, left out"]);
  // the same words twice are one entry
  expect(apply(a.ledger, [{ add: "rule", quote: "use pnpm, never npm" }], SAID).ledger).toEqual(
    a.ledger,
  );
});

test("a fold with no changes keeps every entry; a close drops one and names why", () => {
  const one = apply(EMPTY, ops(SUMMARY).ops, SAID).ledger;
  expect(apply(one, [], []).ledger).toEqual(one);
  const two = apply(one, ops("LEDGER:\n- U2: done in 9f8e7d6\n- U9: no such id\nNOW:\nx").ops, []);
  expect(two.ledger.entries.map((e) => e.id)).toEqual(["U1", "U3"]);
  expect(two.notes).toEqual(['- closed [U2] ask "fix the flaky login test": done in 9f8e7d6']);
  // ids are never reused
  expect(apply(two.ledger, [{ add: "ask", quote: "please" }], SAID).ledger.entries.at(-1)?.id).toBe(
    "U4",
  );
});

test("over the cap the oldest decisions drop first, then asks; rules never drop", () => {
  const long = (w: string) => `${w} ${"x".repeat(300)}`;
  const said = ["r1", "r2", "d1", "d2", "a1"].map(long);
  const add = (kind: "rule" | "ask" | "decision", w: string) => ({ add: kind, quote: long(w) });
  const a = apply(
    EMPTY,
    [add("rule", "r1"), add("decision", "d1"), add("ask", "a1"), add("decision", "d2"), add("rule", "r2")],
    said,
    200,
  );
  expect(a.ledger.entries.map((e) => e.quote.slice(0, 2))).toEqual(["r1", "r2"]);
  expect(a.notes.map((n) => n.slice(0, 40))).toEqual([
    "- ledger over its cap: dropped [U2] deci",
    "- ledger over its cap: dropped [U4] deci",
    "- ledger over its cap: dropped [U3] ask ",
  ]);
});

test("the recap shows asks, then rules, then decisions; the summarizer sees the ids", () => {
  const l = apply(EMPTY, ops(SUMMARY).ops, SAID).ledger;
  expect(render(l)).toBe(
    `USER LEDGER (the user's own words, carried by code: an ask stays until done, a rule until the user reverses it):
Asks:
- [U2] "fix the flaky login test"
Rules:
- [U1] "use pnpm, never npm"
Decisions:
- [U3] "go with the virtual list"`,
  );
  expect(render(EMPTY)).toBe("");
  expect(forPrompt(l)).toMatch(/\n\[U2\] ask: "fix the flaky login test"\n/);
  expect(forPrompt(EMPTY)).toBe("The user ledger is empty.");
});

test("a recap from before the ledger moves its RULES over as rules", () => {
  const prior =
    '[Recap of this session x]\nRULES:\n- "never print env files"\n- use pnpm\nNOW:\nx\nDONE:\n- a';
  expect(seed(prior)).toEqual({
    next: 3,
    entries: [
      { id: "U1", kind: "rule", quote: "never print env files" },
      { id: "U2", kind: "rule", quote: "use pnpm" },
    ],
  });
  expect(seed(undefined)).toEqual(EMPTY);
  expect(seed("[Recap]\nNOW:\nx")).toEqual(EMPTY);
});

// Through the hooks: three folds; the summarizer copies nothing, and the ledger still holds.
const msg = (role: "user" | "assistant", text: string, handle: string) => ({
  role,
  text,
  toolUses: [],
  handle,
});
const wrap = (s: string) => `This session is being continued.\n\nSummary:\n${s}\nEND`;

test("the ledger rides through folds whose summaries never repeat it", async ($, on) => {
  const told: (string | undefined)[] = [];
  const replies = [
    wrap('LEDGER:\n+ rule: "use pnpm, never npm"\n+ ask: "add a clear command"\n+ rule: "made up"\nNOW:\nclear\nDONE:\n- add'),
    wrap("<system-reminder>\n<tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nLEDGER:\nnone\nNOW:\nclear\nDONE:\n- list"),
    wrap("LEDGER:\n- U2: done in d1f97ca\nNOW:\nnothing open\nDONE:\n- clear"),
  ];
  on("session.compact", (_$: unknown, e: { instructions?: string }) => {
    told.push(e.instructions);
    return { messages: [msg("user", replies[told.length - 1] as string, `S${told.length}`)] };
  });
  on("ui.invalidate", () => ({ value: undefined }));
  on("session.id", () => ({ value: "sess" }));
  on("fs.write", () => ({ value: undefined }));
  on("prompt.compose", () => ({ sections: [] }));
  const big = (h: string) => msg("assistant", "b".repeat(35_000), h);

  let ms = [
    msg("user", "Rules: use pnpm, never npm. Now add a clear command.", "h0"),
    big("h1"),
    msg("user", "go on", "h2"),
    msg("assistant", "ok", "h3"),
  ];
  for (let i = 0; i < 3; i++) {
    const r = (await $.session.compact({ trigger: "manual", messages: ms } as never)) as SessionCompacted;
    ms = [...(r.messages as never[]), big(`x${i}`), msg("user", `more ${i}`, `y${i}`)];
  }
  // the summarizer is shown the ledger with its ids, so it writes only changes
  expect(told[1]).toMatch(/\[U1\] rule: "use pnpm, never npm"\n\[U2\] ask: "add a clear command"/);
  const composed = await $.prompt.compose({
    model: "m",
    promptModel: "m",
    surfaces: [],
    tools: [],
    outputStyle: null,
    traits: [],
  } as never);
  const recap = composed.sections.at(-1)?.text;
  expect(recap).toMatch(/Rules:\n- \[U1\] "use pnpm, never npm"\nNOW:\nnothing open/);
  expect(recap).not.toMatch(/Asks:|made up|system-reminder/);
  expect(recap).toMatch(/- closed \[U2\] ask "add a clear command": done in d1f97ca/);
});
