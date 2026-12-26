// The Recall tool: its name, when-rules and input, turned into recall.mjs's argv.
export const RECALL = "Recall";

export const RECALL_DESCRIPTION = `Searches this session's whole transcript, compacted parts included: the user's and your text, tool calls, tool results and subagents. Read only. Use it when the recap lacks a detail: a command, a path, an id, an error, the user's exact words. "words": every word must match, case ignored; "regex": true reads them as one pattern. Hits come newest first, each with its uuid and chapter (compactions before it). "around": a hit's uuid, to see that turn in full with 2 turns each side.`;

export const RECALL_SCHEMA = {
  type: "object",
  properties: {
    words: { type: "string", description: "What to find: words that must all match, or a pattern with regex." },
    regex: { type: "boolean", description: "Read words as one regular expression." },
    around: { type: "string", description: "A hit's uuid: show that turn in full instead of searching." },
    source: { type: "string", description: "With around: the hit's source, when it is subagent:<id>." },
    limit: { type: "number", description: "Most hits to show (20)." },
  },
} as const;

export type RecallInput = {
  words?: string;
  regex?: boolean;
  around?: string;
  source?: string;
  limit?: number;
};

/** recall.mjs's arguments, or the reason there are none. */
export const recallArgv = (i: RecallInput, session: string): string[] | string => {
  const base = ["--session", session];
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
