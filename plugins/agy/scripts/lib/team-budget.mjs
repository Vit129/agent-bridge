import fs from "node:fs";
import path from "node:path";

export const MAX_TURNS_NO_USAGE = 3;
export const MAX_TASK_MS_NO_USAGE = 30 * 60 * 1000;

// Tokens of one turn: agy and claude usage both carry tokens.total_tokens; else input + output.
export function turnTokens(usage) {
  const t = usage?.tokens;
  if (!t) return null;
  return Number(t.total_tokens) || (Number(t.input_tokens) || 0) + (Number(t.output_tokens) || 0) + (Number(t.thinking_tokens) || 0);
}

export function recordUsage(dir, entry) {
  fs.appendFileSync(path.join(dir, "usage.jsonl"), `${JSON.stringify(entry)}\n`, "utf8");
}

export function teamTokens(dir) {
  const file = path.join(dir, "usage.jsonl");
  if (!fs.existsSync(file)) return 0;
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).reduce((sum, line) => sum + (JSON.parse(line).tokens ?? 0), 0);
}

export const overBudget = (dir, budgetTokens) => budgetTokens != null && teamTokens(dir) >= budgetTokens;
