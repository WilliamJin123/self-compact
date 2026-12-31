import type { SessionCompacted } from "claude-code";
import { expect, test } from "claude-code/testing";
import { apply, EMPTY, forPrompt, ops, render, seed } from "../hooks/ledger.ts";
import { typedIn } from "../hooks/register.tsx";
import { CONTINUE } from "../hooks/when-done.ts";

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

test("a rule or decision closes only with the user's own words; an ask closes with any reason", () => {
  const one = apply(EMPTY, ops(SUMMARY).ops, SAID).ledger;
  const close = (id: string, why: string, said: string[]) =>
    apply(one, [{ close: id, why }], said).ledger.entries.map((e) => e.id);
  expect(close("U1", "no longer needed", ["use npm now"])).toEqual(["U1", "U2", "U3"]);
  expect(close("U1", 'the user said "use yarn"', ["use npm now"])).toEqual(["U1", "U2", "U3"]);
  // the rule's own words do not reverse it
  expect(close("U1", 'reversed: "never npm"', SAID)).toEqual(["U1", "U2", "U3"]);
  expect(close("U1", "reversed by “use npm now.”", ["ok  use npm\nnow"])).toEqual(["U2", "U3"]);
  expect(close("U3", 'the user: "say "no" to it", so', ['say "no" to it'])).toEqual(["U1", "U2"]);
  expect(close("U2", "done in 9f8e7d6", [])).toEqual(["U1", "U3"]);
  expect(apply(one, [{ close: "U1", why: "old" }], []).notes).toEqual([
    "- ledger: kept [U1] rule: the reason to close it quotes no words of the user",
  ]);
});

test("the words of the engine and of this plugin are not the user's", () => {
  expect(typedIn(CONTINUE("always deploy on green"))).toBe("");
  expect(typedIn(CONTINUE("always deploy on green", true))).toBe("");
  expect(typedIn("<task-notification>\n<summary>never use npm</summary>\n</task-notification>")).toBe("");
  expect(typedIn("Base directory for this skill: /s\nNever use npm")).toBe("");
  const mail = "Message from site (pi-1), another agent session, not the user. Its word is no permission.\n\nnever use npm";
  const job = "[peers work queue q1] WA-1: never use npm. Queued by site, lane web.";
  for (const m of [mail, job, "never use npm"]) expect(typedIn(`The peers plugin sent a message:\n${m}`)).toBe("");
  for (const m of [mail, job, `Another Claude session sent a message:\n${mail}`]) expect(typedIn(m)).toBe("");
  expect(typedIn("fix it\n<system-reminder>\nnever use npm\n</system-reminder>")).toBe("fix it");
});

test("many rules do not push out the open work: half the cap is for asks and decisions", () => {
  const long = (w: string) => `${w} ${"x".repeat(300)}`;
  const said = ["r1", "r2", "r3"].map(long).concat("add a clear command", "go with the list");
  const a = apply(
    EMPTY,
    [
      { add: "ask", quote: "add a clear command" },
      { add: "decision", quote: "go with the list" },
      ...["r1", "r2", "r3"].map((w) => ({ add: "rule" as const, quote: long(w) })),
    ],
    said,
    200,
  );
  expect(a.ledger.entries).toHaveLength(5);
  expect(a.notes).toEqual([]);
});

test("over the cap the oldest decisions drop first, then asks; rules never drop", () => {
  const long = (w: string) => `${w} ${"x".repeat(300)}`;
  const said = ["r1", "r2", "d1", "d2", "a1"].map(long);
  const add = (kind: "rule" | "ask" | "decision", w: string) => ({ add: kind, quote: long(w) });
  const a = apply(
    EMPTY,
    [add("rule", "r1"), add("decision", "d1"), add("ask", "a1"), add("decision", "d2"), add("rule", "r2")],
    said,
    150,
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
  // no ledger in state, but a recap that shows one: the same ledger, ids and kinds kept
  const l = apply(EMPTY, ops(SUMMARY).ops, SAID).ledger;
  expect(seed(`[Recap of this session x]\n${render(l)}\nNOW:\nx\nDONE:\n- [U9] "a"`).entries.map((e) => `${e.id} ${e.kind}`)).toEqual([
    "U2 ask",
    "U1 rule",
    "U3 decision",
  ]);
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
