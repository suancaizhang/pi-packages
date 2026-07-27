/** All model-facing strings for subagent tools. */

export const SUBAGENT_SPAWN_TOOL_DESCRIPTION =
  "Spawn a background subagent: a fully autonomous agent with its own context window. " +
  "Choose the harness: pi (in-process pi session), claude (Claude Code), or kiro (kiro-cli). " +
  "Fire-and-forget: returns immediately with an id. The subagent's result is queued back when it settles. " +
  "Max 4 subagents running at once across all harnesses.";

export const SUBAGENT_SPAWN_PROMPT_SNIPPET =
  "Spawn a background subagent on a chosen harness (pi, claude, or kiro) for a self-contained task";

export const SUBAGENT_SPAWN_PROMPT_GUIDELINES = [
  "Use subagent_spawn to delegate self-contained tasks that can run in the background.",
  "Pick the subagent harness deliberately: pi unless you have a reason to prefer claude or kiro.",
  "After subagent_spawn, keep working; results arrive automatically. Only call subagent_wait when you cannot proceed without the result.",
];

export const SUBAGENT_SPAWN_PARAMETER_DESCRIPTIONS = {
  prompt: "Task prompt for the subagent. Must be self-contained: include all needed context and what to report back.",
  name: "Short human-readable name for this subagent, shown in listings and the UI",
  harness: 'Harness: "pi" (in-process pi session), "claude" (Claude Code), or "kiro" (kiro-cli)',
  workingDir: "Trusted working directory (default: current working directory)",
  model: 'Model hint (pi: "provider/model-id"; claude: "sonnet"/"opus"; kiro: model slug). Omit for harness default.',
  reasoningEffort: "Reasoning effort scale: off, minimal, low, medium, high, xhigh, max. Each harness maps to its native equivalent.",
};

export function buildSubagentSpawnResult(opts: { id: string; title: string; harness: string; modelLabel: string; cwd: string }) {
  return `Spawned subagent ${opts.id} "${opts.title}" (${opts.harness}: ${opts.modelLabel}, ${opts.cwd}).\n` +
    `It runs in the background. Its result will be delivered when it finishes, ` +
    `or use subagent_wait to block, subagent_cancel to stop, subagent_check to peek, subagent_list to see all.`;
}

export const SUBAGENT_WAIT_TOOL_DESCRIPTION = "Block until all listed subagents have settled, then return their final outputs.";
export const SUBAGENT_WAIT_PARAMETER_DESCRIPTIONS = { ids: 'Subagent ids to wait for, e.g. ["sa-1", "sa-2"]' };

export const SUBAGENT_CANCEL_TOOL_DESCRIPTION = "Cancel one or more running subagents. Preserves partial session transcripts.";
export const SUBAGENT_CANCEL_PARAMETER_DESCRIPTIONS = { ids: 'Subagent ids to cancel, e.g. ["sa-1", "sa-2"]' };

export const SUBAGENT_CHECK_TOOL_DESCRIPTION = "Peek at a subagent's status and recent activity without blocking.";
export const SUBAGENT_CHECK_PARAMETER_DESCRIPTIONS = { id: "Subagent id" };

export const SUBAGENT_LIST_TOOL_DESCRIPTION = "List all subagents (running and finished) with their harness and status.";

export function buildSubagentResultMessage(opts: { id: string; title: string; status: string; errorText?: string; output: string }) {
  const verb = opts.status === "error" ? "failed" : "finished";
  let text = `Subagent ${opts.id} "${opts.title}" ${verb}.`;
  if (opts.errorText) text += `\nError: ${opts.errorText}`;
  text += `\n\n${opts.output}`;
  return text;
}