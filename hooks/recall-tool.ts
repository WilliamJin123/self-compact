// The Recall tool: its name, when-rules and input, turned into recall.mjs's argv.
export const RECALL = "Recall";

export const RECALL_DESCRIPTION = `Searches this session's older text, compacted parts included: the user's and your messages, tool calls, tool results and subagents. Read only. Use it when the recap lacks a detail: a command, a path, an id, an error, the user's exact words. "words": 2 to 5 rare words find most; the best match comes first, a hit may lack some words ("missing"), and typos are found. "visible" lists matches you still have in view: read them above. "regex": true reads words as one exact pattern, newest first. Each hit has its uuid and chapter (compactions before it). "around": a hit's uuid, to see that turn in full with 2 turns each side.`;

export const RECALL_SCHEMA = {
  type: "object",
  properties: {
    words: { type: "string", description: "What to find: a few rare words, or a pattern with regex." },
    regex: { type: "boolean", description: "Read words as one regular expression." },
    around: { type: "string", description: "A hit's uuid: show that turn in full instead of searching." },
    source: { type: "string", description: "With around: the hit's source, when it is subagent:<id>." },
    limit: { type: "number", description: "Most hits to show (8)." },
  },
} as const;

export type RecallInput = {
  words?: string;
  regex?: boolean;
  around?: string;
  source?: string;
  limit?: number;
};

/** recall.mjs's arguments, or the reason there are none. agent: a subagent asks, and sees nothing of the main session. */
export const recallArgv = (i: RecallInput, session: string, agent = false): string[] | string => {
  const base = ["--session", session, ...(agent ? ["--all"] : [])];
  if (i.around?.trim()) {
    const src = i.source?.trim() ? ["--source", i.source.trim()] : [];
    return [...base, "--around", i.around.trim(), ...src];
  }
  const words = (i.words ?? "").trim();
  if (!words) return "Give words to find, or around: a hit's uuid.";
  const terms = i.regex ? [words] : words.split(/\s+/);
  const limit = typeof i.limit === "number" && i.limit > 0 ? ["--limit", String(Math.floor(i.limit))] : [];
  // after --: a word like "-n" is searched, not read as an option
  return [...base, ...(i.regex ? ["--regex"] : []), ...limit, "--", ...terms];
};

/** What a fold is told about the searches in the text it folds: an answer that was used stays in DONE, which later folds
 *  carry word for word. Without it each fold drops the answer again, and the next one searches again. */
export const keepAnswers = (inputs: readonly unknown[]): string => {
  const words = inputs.map((i) => (i as RecallInput | undefined)?.words?.trim().replace(/\s+/g, " ").slice(0, 120)).filter(Boolean);
  if (!words.length) return "";
  return `In this conversation the assistant had to search its own older text (${RECALL}) for:
${[...new Set(words)].slice(-20).map((w) => `- ${w}`).join("\n")}
For each answer that it then used, add one line under DONE: "- looked up: <what> = <the exact answer>", such as a command, a path, an id or the way to do it. Do this even when a file holds the answer: name the file. Leave out a search that found nothing or was not used. Never write a password, a key or a token: say where it is kept.`;
};
