import { expect, test } from "claude-code/testing";
import { CONTINUE, DESCRIPTION, decide, instructionsFor, limits, stopped, TOOL } from "../hooks/when-done.ts";

test("the gate holds under a small window; the floor never passes the gate", () => {
  expect(limits(300_000, 150_000, 1_000_000)).toEqual({ gate: 300_000, floor: 150_000 });
  expect(limits(300_000, 150_000, 200_000)).toEqual({ gate: 180_000, floor: 150_000 });
  expect(limits(100_000, 150_000, 1_000_000)).toEqual({ gate: 100_000, floor: 100_000 });
  expect(limits(0, 150_000, 1_000_000).gate).toBe(Number.POSITIVE_INFINITY);
  expect(DESCRIPTION.length).toBeLessThan(4096);
});

test("a fold starts only at a clean end: the model's call for this turn, else the gate", () => {
  const pending = {
    turn: "t1",
    instructions: instructionsFor("#12 closed", " the next is #13 "),
  };
  expect(pending.instructions).toBe(
    "Why this fold: the model closed its work and called CompactWhenDone: #12 closed. The report and the call are done. In NOW, write that this work is closed, then this: the next is #13. This paragraph is not the user's words: never quote it in the ledger.",
  );
  expect(instructionsFor("x")).toMatch(/In NOW, write that this work is closed\. This/);
  expect(decide({ pending, turn: "t1", reason: "answer", tokens: 10, gate: 300 })?.by).toBe("done");
  // an interrupt or an error drops the call, and the gate waits for a clean end
  expect(
    decide({ pending, turn: "t1", reason: "aborted", tokens: 999, gate: 300 }),
  ).toBeUndefined();
  expect(decide({ pending, turn: "t1", reason: "error", tokens: 999, gate: 300 })).toBeUndefined();
  // a call from another turn is stale
  expect(decide({ pending, turn: "t2", reason: "answer", tokens: 10, gate: 300 })).toBeUndefined();
  expect(decide({ turn: "t2", reason: "answer", tokens: 300, gate: 300 })?.by).toBe("gate");
  expect(decide({ turn: "t2", reason: "answer", tokens: undefined, gate: 300 })).toBeUndefined();
});

const NAME = "mcp__self-compact__CompactWhenDone";
const end = (turnId: string, reason: "answer" | "aborted" = "answer") =>
  ({ answer: "", durationMs: 1, isAborted: reason === "aborted", turnId, reason }) as never;
const tick = () => new Promise((r) => setTimeout(r, 20));

// The kit's bottom: a fixed context fill, a tool name, compactions and status lines recorded.
// A stand-in for a call on $ answers { value }; a raised event answers its own result.
// biome-ignore lint/suspicious/noExplicitAny: the kit's on, loosely
const engine = (on: any, fill: { tokens: number; fold?: "ok" | string }) => {
  const folds: (string | undefined)[] = [];
  const status: (string | undefined)[] = [];
  const sent: string[] = [];
  on("prompt.submit", (_$: unknown, e: { text: string; context?: string[] }) => {
    sent.push(e.text);
    return { text: e.text, ...(e.context ? { context: e.context } : {}) };
  });
  on("session.usage", () => ({
    value: { startedAt: 0, context: { tokens: fill.tokens, window: 1_000_000 }, rateLimits: [] },
  }));
  // each tool its own name: CompactWhenDone as NAME, Recall as itself
  on("tool.register", (_$: unknown, e: { name: string }) => ({
    value: { tool: e.name === TOOL ? NAME : e.name },
  }));
  on("session.compact", (_$: unknown, e: { instructions?: string }) => {
    folds.push(e.instructions);
    if (fill.fold === "ok") return { messages: [{ role: "user", text: "s", toolUses: [], handle: "S1" }] };
    if (fill.fold) throw new Error(fill.fold);
    return { skip: "kit" };
  });
  on("ui.status", (_$: unknown, e: { text?: string }) => {
    status.push(e.text);
    return { value: undefined };
  });
  on("session.start", (_$: unknown, e: { cwd: string }) => ({ cwd: e.cwd }));
  on("turn.start", (_$: unknown, e: { turnId: string }) => ({ turnId: e.turnId }));
  on("turn.complete", () => ({ text: "" }));
  return { folds, status, sent };
};

test(
  "CompactWhenDone folds as its turn ends, with the model's words first",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000 } },
  async ($, on) => {
    const fill = { tokens: 200_000 };
    const { folds, status } = engine(on, fill);
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    const r = await $.tool.run({
      tool: NAME,
      tool_use_id: "u1",
      why: "#12 closed",
      keep: "#13 next",
    } as never);
    expect(r).toEqual({ result: "Compaction set: it runs as this turn ends.", isEnd: true });
    expect(status).toContain("compact pending");
    expect(folds).toHaveLength(0);
    await $.turn.complete(end("t1"));
    await tick();
    expect(folds).toHaveLength(1);
    expect(folds[0]).toMatch(
      /^Why this fold: the model closed its work and called CompactWhenDone: #12 closed\..*then this: #13 next\./,
    );
    // the same reading at the next end: under the gate, no fold
    await $.turn.start({ text: "more", turnId: "t2" } as never);
    await $.turn.complete(end("t2"));
    await tick();
    expect(folds).toHaveLength(1);
  },
);

test(
  "CompactWhenDone refuses under the floor and in a subagent",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000 } },
  async ($, on) => {
    const fill = { tokens: 60_000 };
    const { folds } = engine(on, fill);
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    const r = (await $.tool.run({ tool: NAME, tool_use_id: "u1", why: "x" } as never)) as {
      result?: string;
      isEnd?: boolean;
    };
    expect(r.result).toBe(
      "Not compacted: the context is 60k tokens, under the 150k floor. End the turn as usual.",
    );
    expect(r.isEnd).toBeUndefined();
    fill.tokens = 200_000;
    const sub = await $.tool.run({
      tool: NAME,
      tool_use_id: "u2",
      why: "x",
      agentId: "a1",
    } as never);
    expect(sub).toEqual({
      deny: "Only the main conversation compacts. A subagent ends with its report.",
    });
    await $.turn.complete(end("t1"));
    await tick();
    expect(folds).toHaveLength(0);
  },
);

test(
  "the hard gate folds between turns, never on an aborted turn or a subagent's end",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000 } },
  async ($, on) => {
    const fill = { tokens: 320_000 };
    const { folds } = engine(on, fill);
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    await $.turn.complete({ ...(end("t1") as object), agentId: "a1" } as never);
    await $.turn.complete(end("t1", "aborted"));
    await tick();
    expect(folds).toHaveLength(0);
    await $.turn.start({ text: "go on", turnId: "t2" } as never);
    await $.turn.complete(end("t2"));
    await tick();
    expect(folds).toHaveLength(1);
    expect(folds[0]).toMatch(
      /^Why this fold: the context passed the hard gate \(300000 tokens\) between turns/,
    );
  },
);

test(
  "hardGateTokens 0 turns the gate off",
  { options: { hardGateTokens: 0, floorTokens: 150_000 } },
  async ($, on) => {
    const { folds } = engine(on, { tokens: 900_000 });
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    await $.turn.complete(end("t1"));
    await tick();
    expect(folds).toHaveLength(0);
  },
);

const CLOSERS = "\\bgit\\s+(-C\\s+\\S+\\s+)?push\\b|\\bgh\\s+pr\\s+merge\\b";

test(
  "a matching command over the floor gets one reminder line, once a turn; the model decides",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000, remindAfter: CLOSERS } },
  async ($, on) => {
    const fill = { tokens: 200_000 };
    const { folds } = engine(on, fill);
    let err = false;
    on("tool.call", () => ({ ref: 1, result: {}, text: "", ...(err ? { isError: true } : {}) }));
    await $.session.start({ cwd: "/w", surface: null } as never);
    const run = async (c: object) =>
      ((await $.tool.call({ tool: "Bash", ...c } as never)) as { context?: string[] }).context;
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    expect(await run({ command: "git status" })).toBeUndefined();
    err = true;
    expect(await run({ command: "git push" })).toBeUndefined();
    err = false;
    expect(await run({ command: "gh pr merge 12", agentId: "a1" })).toBeUndefined();
    expect(await run({ command: "cd x && git push" })).toEqual([
      "Context: 200k tokens. If this closed the work (checked, reported, nothing running, no open question), call CompactWhenDone after your report. If not, go on.",
    ]);
    expect(await run({ command: "gh pr merge 12" })).toBeUndefined();
    await $.turn.complete(end("t1"));
    await tick();
    // a reminder never folds
    expect(folds).toHaveLength(0);
    await $.turn.start({ text: "next", turnId: "t2" } as never);
    expect(await run({ command: "gh pr merge 12" })).toHaveLength(1);
    fill.tokens = 120_000;
    await $.turn.start({ text: "low", turnId: "t3" } as never);
    expect(await run({ command: "git push" })).toBeUndefined();
  },
);

test(
  "an empty remindAfter turns the reminder off",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000, remindAfter: "" } },
  async ($, on) => {
    engine(on, { tokens: 200_000 });
    on("tool.call", () => ({ ref: 1, result: {}, text: "" }));
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "go", turnId: "t1" } as never);
    const r = (await $.tool.call({ tool: "Bash", command: "git push" } as never)) as {
      context?: string[];
    };
    expect(r.context).toBeUndefined();
  },
);

test("CompactWhenDone needs no permission rule; a deny rule still wins", async ($, on) => {
  engine(on, { tokens: 200_000 });
  let core: "ask" | "deny" = "ask";
  on("tool.check", () => ({ decision: core }));
  await $.session.start({ cwd: "/w", surface: null } as never);
  expect((await $.tool.check({ tool: NAME, input: { why: "x" } } as never)).decision).toBe("allow");
  expect((await $.tool.check({ tool: "Bash", input: { command: "ls" } } as never)).decision).toBe(
    "ask",
  );
  core = "deny";
  expect((await $.tool.check({ tool: NAME, input: { why: "x" } } as never)).decision).toBe("deny");
});

test(
  "with next, one turn follows the fold; the gate and a call without next start none",
  { options: { hardGateTokens: 300_000, floorTokens: 150_000 } },
  async ($, on) => {
    const fill = { tokens: 200_000, fold: "ok" };
    const { folds, sent } = engine(on, fill);
    await $.session.start({ cwd: "/w", surface: null } as never);
    await $.turn.start({ text: "compact then reel 2", turnId: "t1" } as never);
    await $.tool.run({ tool: NAME, tool_use_id: "u1", why: "half cut", next: " reel 2 " } as never);
    await $.turn.complete(end("t1"));
    await tick();
    expect(folds).toHaveLength(1);
    expect(sent).toEqual([CONTINUE("reel 2")]);
    // the started turn ends past the gate: a fold, no second prompt
    fill.tokens = 400_000;
    await $.turn.start({ text: CONTINUE("reel 2"), turnId: "t2" } as never);
    await $.turn.complete(end("t2"));
    await tick();
    expect(folds).toHaveLength(2);
    expect(sent).toHaveLength(1);
    // a call without next: a fold, no prompt
    await $.turn.start({ text: "go", turnId: "t3" } as never);
    await $.tool.run({ tool: NAME, tool_use_id: "u3", why: "done" } as never);
    await $.turn.complete(end("t3"));
    await tick();
    expect(folds).toHaveLength(3);
    expect(sent).toHaveLength(1);
  },
);

test("a fold that fails or is skipped still starts the next turn, and says so; one the user stopped is told apart", async ($, on) => {
  const fill: { tokens: number; fold?: string } = { tokens: 200_000 };
  const { sent } = engine(on, fill);
  await $.session.start({ cwd: "/w", surface: null } as never);
  const go = async (t: string, fold?: string) => {
    fill.fold = fold;
    await $.turn.start({ text: "x", turnId: t } as never);
    await $.tool.run({ tool: NAME, tool_use_id: t, why: "half", next: "reel 2" } as never);
    await $.turn.complete(end(t));
    await tick();
  };
  await go("t1");
  await go("t2", "overloaded");
  expect(sent).toEqual([CONTINUE("reel 2", true), CONTINUE("reel 2", true)]);
  // the kit hides a thrown error's text, so its reading is checked alone
  expect(["Request was aborted.", "Compaction cancelled", "overloaded"].map((m) => stopped(new Error(m)))).toEqual([true, true, false]);
});

test("under the floor, next says go on now", { options: { floorTokens: 150_000 } }, async ($, on) => {
  engine(on, { tokens: 60_000 });
  await $.session.start({ cwd: "/w", surface: null } as never);
  await $.turn.start({ text: "go", turnId: "t1" } as never);
  const r = (await $.tool.run({ tool: NAME, tool_use_id: "u1", why: "x", next: "reel 2" } as never)) as {
    result?: string;
  };
  expect(r.result).toBe("Not compacted: the context is 60k tokens, under the 150k floor. Go on now with: reel 2");
});

const notice = (status: string, summary: string) =>
  `<task-notification>\n<task-id>b1</task-id>\n<status>${status}</status>\n<summary>${summary}</summary>\n</task-notification>`;

test("after a closed-work fold, a passed command starts no turn; it rides on the next prompt", async ($, on) => {
  const { folds, sent } = engine(on, { tokens: 200_000 });
  await $.session.start({ cwd: "/w", surface: null } as never);
  await $.turn.start({ text: "push it", turnId: "t1" } as never);
  await $.tool.run({ tool: NAME, tool_use_id: "u1", why: "pushed" } as never);
  await $.turn.complete(end("t1"));
  await tick();
  expect(folds).toHaveLength(1);
  const origin = { kind: "task-notification" } as const;
  const ok = notice("completed", 'Background command "Push and wait for CI" completed (exit code 0)');
  const r = (await $.prompt.submit({ text: ok, origin } as never)) as { drop?: string };
  expect(r.drop).toContain("Push and wait for CI");
  // a failure still wakes it, and brings the held notice, once
  const bad = notice("completed", 'Background command "Push and wait for CI" completed (exit code 1)');
  const woken = (await $.prompt.submit({ text: bad, origin } as never)) as { text?: string; context?: string[] };
  expect(woken.text).toBe(bad);
  expect(woken.context?.join("")).toContain("did not wake you");
  expect(sent).toEqual([bad]);
  // the model may have started a command after it and wait for it: a notice wakes it again
  const next = (await $.prompt.submit({ text: ok, origin } as never)) as { text?: string; context?: string[] };
  expect(next.text).toBe(ok);
  expect(next.context).toBeUndefined();
});

test("a held notice rides on the user's next prompt", async ($, on) => {
  engine(on, { tokens: 200_000 });
  await $.session.start({ cwd: "/w", surface: null } as never);
  await $.turn.start({ text: "push it", turnId: "t1" } as never);
  await $.tool.run({ tool: NAME, tool_use_id: "u1", why: "pushed" } as never);
  await $.turn.complete(end("t1"));
  await tick();
  const ok = notice("completed", 'Background command "Wait for CI" completed (exit code 0)');
  await $.prompt.submit({ text: ok, origin: { kind: "task-notification" } } as never);
  const p = (await $.prompt.submit({ text: "next thing", origin: { kind: "composer" } } as never)) as {
    context?: string[];
  };
  expect(p.context?.join("")).toContain("Wait for CI");
});

test("after a gate fold, every notice wakes the model: the work may be open", { options: { hardGateTokens: 100_000 } }, async ($, on) => {
  engine(on, { tokens: 200_000 });
  await $.session.start({ cwd: "/w", surface: null } as never);
  await $.turn.start({ text: "film", turnId: "t1" } as never);
  await $.turn.complete(end("t1"));
  await tick();
  const ok = notice("completed", 'Background command "Frame pass" completed (exit code 0)');
  const r = (await $.prompt.submit({ text: ok, origin: { kind: "task-notification" } } as never)) as { text?: string };
  expect(r.text).toBe(ok);
});

test("a Recall that throws is its own error, never 'no hook answered'", async ($, on) => {
  engine(on, { tokens: 10 });
  on("session.id", () => ({ value: "s1" }));
  on("process.run", () => {
    throw new Error("timed out after 120000 ms");
  });
  await $.session.start({ cwd: "/w", surface: null } as never);
  const r = (await $.tool.run({ tool: "mcp__self-compact__Recall", tool_use_id: "u1", words: "x" } as never)) as {
    result?: string;
    isError?: boolean;
  };
  expect(r.isError).toBe(true);
  expect(r.result).toMatch(/^Recall failed: /);
});
