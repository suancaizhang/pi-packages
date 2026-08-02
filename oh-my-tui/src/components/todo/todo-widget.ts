/**
 * TodoWidget — 编辑器上方的任务计划 widget
 *
 * 分阶段渲染：
 * - planning: 全部 not-started → 📋 任务规划
 * - executing: 有 in-progress → ▶ 执行中，高亮当前项
 * - done: 全部 completed → ✓ 全部完成（3 秒窗口）
 *
 * 紧凑模式：>5 项时折叠已完成项，只显示未完成 + 进度条
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { STATUS_ICONS, type TodoItem, type TodoStats } from "./types.js";
import type { TodoStateManager } from "./state-manager.js";

export const TODO_WIDGET_ID = "omt:todos";

// ── 常量 ──────────────────────────────────────────────────────────────────

const BAR_FILLED = "█";
const BAR_EMPTY = "░";
const BAR_WIDTH = 8;
const COMPACT_THRESHOLD = 5;
const DONE_WINDOW_MS = 3_000;

// ── 阶段判定 ──────────────────────────────────────────────────────────────

type WidgetPhase = "planning" | "executing" | "done" | "mixed";

function detectPhase(todos: TodoItem[]): WidgetPhase {
  const hasCompleted = todos.some(t => t.status === "completed");
  const hasInProgress = todos.some(t => t.status === "in-progress");
  const hasNotStarted = todos.some(t => t.status === "not-started");
  const allCompleted = todos.every(t => t.status === "completed");

  if (allCompleted) return "done";
  if (hasInProgress) return "executing";
  if (!hasCompleted && hasNotStarted) return "planning";
  return "mixed";
}

// ── 渲染函数 ──────────────────────────────────────────────────────────────

function renderProgressBar(stats: TodoStats): string {
  const { total, completed } = stats;
  if (total === 0) return "";
  const t = currentTheme;
  const ratio = completed / total;
  const filled = Math.round(ratio * BAR_WIDTH);
  const empty = BAR_WIDTH - filled;
  const bar = t.fg("success", BAR_FILLED.repeat(filled))
    + t.fg("textMuted", BAR_EMPTY.repeat(empty));
  const pct = t.fg("textDim", ` ${Math.round(ratio * 100)}%`);
  return bar + pct;
}

function statusIcon(status: TodoItem["status"]): string {
  const t = currentTheme;
  const icon = STATUS_ICONS[status] ?? "?";
  switch (status) {
    case "completed": return t.fg("success", icon);
    case "in-progress": return t.fg("warning", icon);
    default: return t.fg("textMuted", icon);
  }
}

/** 当前执行中的项用高亮 + 箭头标记 */
function formatTitle(todo: TodoItem, isCurrent: boolean): string {
  const t = currentTheme;
  switch (todo.status) {
    case "completed":
      return t.dim(t.fg("textMuted", todo.title));
    case "in-progress":
      return isCurrent
        ? t.boldFg("accent", todo.title)
        : t.boldFg("warning", todo.title);
    default:
      return t.fg("textDim", todo.title);
  }
}

// ── Widget 工厂 ───────────────────────────────────────────────────────────

/**
 * 更新（或清除）todo widget。
 */
export function updateTodoWidget(state: TodoStateManager, ctx: ExtensionContext): void {
  const todos = state.read();

  if (todos.length === 0) {
    ctx.ui.setWidget(TODO_WIDGET_ID, undefined);
    return;
  }

  ctx.ui.setWidget(TODO_WIDGET_ID, (_tui, _theme) => {
    const currentTodos = state.read();
    if (currentTodos.length === 0) {
      setTimeout(() => ctx.ui.setWidget(TODO_WIDGET_ID, undefined), 0);
      return { render: () => [], invalidate: () => {} };
    }

    const stats: TodoStats = state.getStats();
    const phase = detectPhase(currentTodos);
    const t = currentTheme;

    return {
      render(width: number) {
        const lines: string[] = [];
        const safeWidth = Math.max(1, width);

        // ── 标题行：进度条合并到标题行 ──
        const header = buildHeader(phase, stats, t);
        const bar = phase !== "done" ? ` ${renderProgressBar(stats)}` : "";
        lines.push(truncateToWidth(header + bar, safeWidth, "…"));

        // ── Todo 条目 ──
        if (phase === "done") {
          // 完成状态：显示简约完成摘要
          const summaryLines = buildDoneSummary(currentTodos, stats, t, safeWidth);
          lines.push(...summaryLines);
        } else {
          const todoLines = buildTodoLines(currentTodos, phase, t, safeWidth);
          lines.push(...todoLines);
        }

        return lines;
      },
      invalidate: () => {},
    };
  });
}

// ── 构建标题行 ────────────────────────────────────────────────────────────

function buildHeader(phase: WidgetPhase, stats: TodoStats, t: typeof currentTheme): string {
  switch (phase) {
    case "planning":
      return t.fg("accent", "📋 任务规划 ")
        + t.fg("textDim", `· ${stats.total} 项`);
    case "executing":
      return t.fg("warning", "▶ 执行中 ")
        + t.fg("textDim", `· ${stats.completed}/${stats.total}`);
    case "done":
      return t.fg("success", "✓ 全部完成 ")
        + t.fg("textDim", `· ${stats.total} 项`);
    case "mixed":
      return t.fg("accent", "📋 任务列表 ")
        + t.fg("textDim", `· ${stats.completed}/${stats.total}`);
  }
}

// ── 构建完成摘要 ──────────────────────────────────────────────────────────

function buildDoneSummary(todos: TodoItem[], stats: TodoStats, t: typeof currentTheme, safeWidth: number): string[] {
  // 提取有 description 的项作为完成要点
  const keyItems = todos.filter(t => t.description && t.description.length > 20);
  const parts: string[] = [];

  if (stats.total <= 3) {
    // 少量任务：直接列出标题
    for (const todo of todos) {
      parts.push(`  ${t.fg("success", STATUS_ICONS.completed)} ${t.fg("textDim", todo.title)}`);
    }
  } else {
    // 大量任务：显示统计
    parts.push(`  ${t.fg("success", "✓")} ${t.fg("textDim", `全部 ${stats.total} 项完成`)}`);
    if (keyItems.length > 0) {
      const highlights = keyItems.slice(0, 2).map(t => t.title).join("、");
      parts.push(`  ${t.fg("textMuted", "⎿")} ${t.dim(highlights)}`);
    }
  }

  return parts.map(line => truncateToWidth(line, safeWidth, "…"));
}

// ── 构建 Todo 行 ──────────────────────────────────────────────────────────

function buildTodoLines(
  todos: TodoItem[],
  phase: WidgetPhase,
  t: typeof currentTheme,
  safeWidth: number,
): string[] {
  const lines: string[] = [];

  // 紧凑模式：折叠已完成项
  const showAll = todos.length <= COMPACT_THRESHOLD || phase === "planning";
  const visible = showAll
    ? todos
    : todos.filter(t => t.status !== "completed");

  const foldedCount = todos.length - visible.length;

  for (const todo of visible) {
    const isCurrent = todo.status === "in-progress"
      && todos.filter(t => t.status === "in-progress").length === 1;
    const icon = statusIcon(todo.status);
    const id = t.fg("accent", `${todo.id}.`);
    const title = formatTitle(todo, isCurrent);
    let line = `  ${icon} ${id} ${title}`;

    // 当前执行项：追加 description 摘要
    if (isCurrent && todo.description) {
      const desc = truncateToWidth(todo.description, 40, "…");
      line += `  ${t.fg("textMuted", "—")} ${t.dim(desc)}`;
    }

    lines.push(truncateToWidth(line, safeWidth, "…"));
  }

  // 折叠提示
  if (foldedCount > 0) {
    lines.push(truncateToWidth(
      `  ${t.fg("textMuted", `⋯ 还有 ${foldedCount} 项已完成`)}`,
      safeWidth,
      "…",
    ));
  }

  return lines;
}

/** 清除 widget */
export function clearTodoWidget(ctx: ExtensionContext): void {
  ctx.ui.setWidget(TODO_WIDGET_ID, undefined);
}