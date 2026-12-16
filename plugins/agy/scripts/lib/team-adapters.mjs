import { runAgyTask } from "./agy.mjs";
import { runClaudePrompt } from "./claude.mjs";
import { CLAUDE_TASK_TIMEOUT_MS } from "./split-plan.mjs";

// Maps the real runners to the team runner contract: { exitCode, rendered, sessionId|conversationId, usage }.
// Workers edit files in their own worktree, so claude runs with edit permission and a persisted session
// (needed for --resume) and agy skips its permission prompts like the existing split-plan runners.
// shortcut: claude -p prints nothing until it ends, so a claude turn cannot touch() the stall watch;
// its stall limit is the whole turn. Raise stall_minutes for long claude tasks.
export function createRealRunners({ runClaude = runClaudePrompt, runAgy = runAgyTask, agyOptions = {} } = {}) {
  return {
    claude: async req => {
      const result = await runClaude(req.prompt, {
        cwd: req.cwd, edit: true, persist: true, model: req.model ?? undefined, resume: req.resume ?? undefined,
        lean: Boolean(req.lean), signal: req.signal, timeoutMs: CLAUDE_TASK_TIMEOUT_MS
      });
      const failure = result.exitCode !== 0 ? `\n\n${result.stderr || "claude failed"}` : "";
      return { exitCode: result.exitCode, rendered: `${result.text ?? ""}${failure}`.trim(), sessionId: result.sessionId ?? null, usage: result.usage ?? null };
    },
    agy: async req => {
      const result = await runAgy(req.cwd, req.prompt, {
        dangerouslySkipPermissions: true, ...agyOptions, model: req.model ?? agyOptions.model ?? undefined,
        conversation: req.resume ?? undefined, signal: req.signal, onProgress: () => req.touch?.()
      });
      const failure = result.exitCode !== 0 ? `\n\n${result.stderr || "agy failed"}` : "";
      return { exitCode: result.exitCode, rendered: `${result.stdout ?? ""}${failure}`.trim(), conversationId: result.conversationId ?? null, usage: result.usage ?? null };
    }
  };
}
