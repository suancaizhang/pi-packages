import type { Theme } from "@earendil-works/pi-coding-agent";

export interface ContextUtilization {
  tokens?: number | null;
  contextWindow?: number | null;
}

function usableTokens(v: number | null | undefined) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
}
function usableCapacity(v: number | null | undefined) {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined;
}

export function contextPercent(usage: ContextUtilization) {
  const t = usableTokens(usage.tokens);
  const c = usableCapacity(usage.contextWindow);
  if (t === undefined || c === undefined) return undefined;
  return Math.round(Math.min(100, Math.max(0, (t / c) * 100)));
}

export function formatCompactTokens(count: number) {
  if (count < 1000) return Math.round(count).toString();
  if (count < 10000) return `${(count / 1000).toFixed(1)}k`;
  if (count < 1000000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1000000).toFixed(1)}M`;
}

export function formatContextUtilization(usage: ContextUtilization) {
  const c = usableCapacity(usage.contextWindow);
  if (c === undefined) return "";
  const p = contextPercent(usage);
  return `${p === undefined ? "?" : p}%/${formatCompactTokens(c)}`;
}

interface ActivityCounts { running: number; done: number; failed: number }
const SQ = "■";

export function formatActivityStatus(theme: Theme, counts: ActivityCounts) {
  const parts: string[] = [];
  if (counts.running > 0) parts.push(theme.fg("warning", `${SQ} ${counts.running} running`));
  if (counts.done > 0) parts.push(theme.fg("success", `${SQ} ${counts.done} done`));
  if (counts.failed > 0) parts.push(theme.fg("error", `${SQ} ${counts.failed} failed`));
  parts.push(theme.fg("accent", "/subagents") + theme.fg("dim", " to view"));
  return `${theme.fg("muted", "subagents:")} ${parts.join(theme.fg("dim", " · "))}`;
}