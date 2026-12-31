import type { Hook } from "claude-code";

// Self-compaction: the model calls CompactWhenDone when work is cleanly closed; a hard gate
// compacts between turns past a token count. Both fire at the main loop's turn.complete: a compaction
// raises no turn.complete, so neither can loop (a probe at session.state idle looped: each fold raises busy, idle).
// Engine autocompact stays on as the mid-turn backstop, set above the gate in settings.

export const TOOL = "CompactWhenDone";
// Under the model's window the gate holds this share, so a smaller model still trips it.
const WINDOW_SHARE = 0.9;

// The when-rules live here: a tool description is always loaded, a skill only when the model already knows.
export const DESCRIPTION = `Compacts the conversation when this turn ends. Call it only when the work is done: checked, committed, task closed, final report given, nothing still running, no open question. Never mid-task or for length alone: a hard limit compacts by itself. Call it last; write nothing after it. Under the floor it refuses. Nothing wakes you after the fold: if the user asked for more work after it, put that in "next" and the plugin starts one turn for it; without "next", never say you will go on.`;

export const SCHEMA = {
  type: "object",
  properties: {
    why: { type: "string", description: "What closed (task ids)." },
    keep: {
      type: "string",
      description:
        "What the recap must carry: the next task, an open question, a fact no file holds. Omit if none.",
    },
    next: {
      type: "string",
      description:
        "Work the user asked for after the fold: the plugin starts one turn with it once the fold ends. Omit when nothing waits.",
    },
  },
  required: ["why"],
  additionalProperties: false,
};

// A Bash command that often closes work: its result gets one line; the model decides.
export const REMIND = (tokens: number) =>
  `Context: ${k(tokens)} tokens. If this closed the work (checked, reported, nothing running, no open question), call CompactWhenDone after your report. If not, go on.`;

// The setting's regex; a bad or empty one turns the reminder off.
export const remindRule = (src: unknown) => {
  if (typeof src !== "string" || !src.trim()) return undefined;
  try {
    return new RegExp(src);
  } catch {
    return undefined;
  }
};

// The token counts it acts at. hard 0: no gate.
export const limits = (hard: number, floor: number, window: number) => {
  const gate = hard > 0 ? Math.min(hard, Math.floor(window * WINDOW_SHARE)) : Infinity;
  return { gate, floor: Math.min(floor, gate) };
};

// The summarizer read the model's words as a user rule: say what they are.
export const instructionsFor = (why: string, keep?: string) =>
  `Why this fold: the model closed its work and called CompactWhenDone: ${why.trim()}. The report and the call are done. In NOW, write that this work is closed${keep?.trim() ? `, then this: ${keep.trim()}` : ""}. This paragraph is not the user's words: never quote it in the ledger.`;

// The fold at a main turn's end: the model's call for this turn, else the gate.
export const decide = (o: {
  pending?: { turn: string; instructions: string; next?: string };
  turn: string;
  reason: string;
  tokens?: number;
  gate: number;
}): { by: "done" | "gate"; instructions: string; next?: string } | undefined => {
  if (o.reason !== "answer") return undefined;
  if (o.pending?.turn === o.turn)
    return {
      by: "done" as const,
      instructions: o.pending.instructions,
      ...(o.pending.next?.trim() ? { next: o.pending.next.trim() } : {}),
    };
  if ((o.tokens ?? 0) >= o.gate)
    return {
      by: "gate" as const,
      instructions: `Why this fold: the context passed the hard gate (${o.gate} tokens) between turns. Work may be open: NOW names it and its next step exactly. This paragraph is not the user's words: never quote it in the ledger.`,
    };
  return undefined;
};

export const k = (n: number) => `${Math.round(n / 1000)}k`;

// The one turn a fold starts: only from the model's own `next`, never from the gate or an idle signal.
// A fold that failed still starts it: the user asked for that work, and nothing else would wake the model.
export const CONTINUE = (next: string, failed = false) =>
  `${failed ? "The fold failed, and the context is as it was." : "The fold is done."} Go on with the work the user asked for after it: ${next}`;
// Our own prompt, in the shape of one the user typed.
export const isContinue = (text: string) => /^The fold (is done|failed, and the context is as it was)\. Go on with the work /.test(text);
// The user stopped the fold (Escape): then nothing goes on by itself.
export const stopped = (err: unknown) => /abort|cancel/i.test(String((err as Error)?.message ?? err));

// Detached: a fold runs a model call; the turn.complete chain does not wait on it.
// With `next`, one prompt follows once the fold settles (it waits for idle); a new turn folds again only by a new call.
export function fold($: Parameters<Hook<"turn.complete">>[0], instructions: string, next?: string) {
  $.session
    .compact({ instructions })
    .then(
      (r) => {
        $.ui.status(r.skip === undefined ? undefined : `compact skipped: ${r.skip}`);
        return r.skip === undefined ? "done" : "failed";
      },
      (err) => {
        $.ui.status(`compact failed: ${String(err).slice(0, 120)}`);
        return stopped(err) ? "stopped" : "failed";
      },
    )
    .then((end) => (next && end !== "stopped" ? $.prompt.submit({ text: CONTINUE(next, end === "failed") }) : undefined))
    .catch((err) => $.ui.status(`continue failed: ${String(err).slice(0, 120)}`));
}
