import type { SessionCompacted } from "claude-code";
import { expect, test } from "claude-code/testing";

// A fold through the hooks: the recap goes to state and to the system prompt, never to the messages.
const msg = (role: "user" | "assistant", text: string, handle: string) => ({
  role,
  text,
  toolUses: [],
  handle,
});
const compose = (traits: string[]) =>
  ({ model: "m", promptModel: "m", surfaces: [], tools: [], outputStyle: null, traits }) as never;
const SUMMARY =
  "This session is being continued.\n\nSummary:\nRULES:\n- keep it short\nNOW:\nwork on X\nDONE:\n- did Y\nEND";

test("a fold sends its recap as the last system prompt section, and no message holds it", async ($, on) => {
  const told: (string | undefined)[] = [];
  const input = [
    msg("user", "a".repeat(35_000), "h0"),
    msg("assistant", "b".repeat(35_000), "h1"),
    msg("user", "next ask", "h2"),
    msg("assistant", "ok", "h3"),
  ];
  on("session.compact", (_$: unknown, e: { instructions?: string }) => {
    told.push(e.instructions);
    return { messages: [msg("user", SUMMARY, "S1")] };
  });
  on("prompt.compose", () => ({
    sections: [{ id: "intro", text: "You are Claude.", scope: "shared" }],
  }));
  on("ui.invalidate", () => ({ value: undefined }));
  on("session.id", () => ({ value: "sess" }));
  on("fs.write", () => ({ value: undefined }));

  // before any fold: the prompt as the engine made it
  const before = await $.prompt.compose(compose([]));
  expect(before.sections.map((s) => s.id)).toEqual(["intro"]);

  const r = (await $.session.compact({
    trigger: "manual",
    messages: input,
  } as never)) as SessionCompacted;
  expect(r.messages.some((m) => m.text.startsWith("[Recap of this session"))).toBe(false);
  expect(r.messages.map((m) => m.handle)).toEqual(["h2", "h3"]);

  const after = await $.prompt.compose(compose([]));
  const last = after.sections.at(-1);
  expect(last?.id).toBe("self-compact:recap");
  expect(last?.scope).toBe("session");
  expect(last?.text).toMatch(/^\[Recap of this session before this point/);
  expect(last?.text).toMatch(/RULES:\n- keep it short\nNOW:\nwork on X\nDONE:\n- did Y/);

  // a teammate renders its lead's prompt: no recap there
  const mate = await $.prompt.compose(compose(["teammate"]));
  expect(mate.sections.map((s) => s.id)).toEqual(["intro"]);

  // the next fold: the summarizer is handed the earlier recap, since no message holds it
  await $.session.compact({
    trigger: "manual",
    messages: [...r.messages, msg("assistant", "c".repeat(35_000), "h4")],
  } as never);
  expect(told[1]).toMatch(/The earlier recap, from the system prompt[\s\S]*- keep it short/);
});

test("state that cannot be read: the engine folds alone, and nothing is saved over it", async ($, on) => {
  const saved: unknown[] = [];
  const input = [msg("user", "a".repeat(35_000), "h0"), msg("assistant", "ok", "h1")];
  on("session.compact", () => ({ messages: [msg("user", SUMMARY, "S1")] }));
  on("ui.invalidate", () => ({ value: undefined }));
  on("session.id", () => ({ value: "sess" }));
  on("fs.write", () => ({ value: undefined }));
  on("state.get", () => ({ deny: "state is down" }) as never);
  on("state.set", (_$: unknown, e: unknown) => {
    saved.push(e);
    return { value: undefined };
  });
  const r = (await $.session.compact({ trigger: "manual", messages: input } as never)) as SessionCompacted;
  expect(r.messages.map((m) => m.handle)).toEqual(["S1"]);
  expect(saved).toEqual([]);
});

test("the recap and the ledger are saved in one write; a chat that holds the two old keys goes on", async ($, on) => {
  const rule = { id: "U1", kind: "rule", quote: "use pnpm, never npm" };
  // As a live chat left it: the recap and the ledger under a key each.
  const state: Record<string, unknown> = {
    recap: "[Recap of this session before this point]\nDONE:\n- old work",
    ledger: { next: 2, entries: [rule] },
  };
  const saved: string[] = [];
  const told: (string | undefined)[] = [];
  on("state.get", (_$: unknown, e: unknown) => ({ value: { value: state[(e as { key: string }).key] } }) as never);
  on("state.set", (_$: unknown, e: unknown) => {
    const { key, value } = e as { key: string; value: unknown };
    saved.push(key);
    state[key] = value;
    return { value: undefined } as never;
  });
  on("session.compact", (_$: unknown, e: { instructions?: string }) => {
    told.push(e.instructions);
    return { messages: [msg("user", SUMMARY, "S1")] };
  });
  on("prompt.compose", () => ({ sections: [] }));
  on("ui.invalidate", () => ({ value: undefined }));
  on("session.id", () => ({ value: "sess" }));
  on("fs.write", () => ({ value: undefined }));
  const section = async () => (await $.prompt.compose(compose([]))).sections.at(-1)?.text;
  const input = [msg("user", "a".repeat(35_000), "h0"), msg("assistant", "ok", "h1")];

  expect(await section()).toMatch(/- old work/);
  await $.session.compact({ trigger: "manual", messages: input } as never);
  expect(told[0]).toMatch(/\[U1\] rule: "use pnpm, never npm"[\s\S]*- old work/);
  expect(saved).toEqual(["fold"]);
  expect(state.fold).toMatchObject({ ledger: { entries: [rule] } });
  expect(await section()).toMatch(/\[U1\] "use pnpm, never npm"[\s\S]*work on X/);

  // Once saved under the one key, the old keys are no longer read.
  state.recap = "STALE RECAP";
  state.ledger = { next: 2, entries: [{ ...rule, quote: "STALE RULE" }] };
  expect(await section()).not.toMatch(/STALE/);
  await $.session.compact({ trigger: "manual", messages: input } as never);
  expect(told[1]).toMatch(/- did Y/);
  expect(told[1]).not.toMatch(/STALE/);
});
