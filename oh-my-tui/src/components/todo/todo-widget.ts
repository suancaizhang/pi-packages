/**
 * TodoWidget — 编辑器上方的任务计划 widget
 *
 * 渲染风格：
 * - 标题行：📋 任务计划 · N/M + 进度条
 * - 每个 todo 一行：状态图标 + ID + 标题
 * - completed → 删除线 + dim
 * - in-progress → warning 色高亮
 * - not-started → dim
 *
 * 使用 oh-my-tui 的 currentTheme（chalk hex），而非 pi 内建 Theme。
 * 通过 ctx.ui.setWidget("omt:todos", factory) 挂载。
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { STATUS_ICONS, type TodoItem, type TodoStats } from "./types.js";
import type { TodoStateManager } from "./state-manager.js";

export const TODO_WIDGET_ID = "omt:todos";

/** 进度条字符 */
const BAR_FILLED = "█";
const BAR_EMPTY = "░";
const BAR_WIDTH = 10;

function renderProgressBar(completed: number, total: number): string {
  if (total === 0) return "";
  const ratio = completed / total;
  const filled = Math.round(ratio * BAR_WIDTH);
  const empty = BAR_WIDTH - filled;
  const t = currentTheme;

  const bar =
    t.fg("success", BAR_FILLED.repeat(filled)) +
    t.fg("textMuted", BAR_EMPTY.repeat(empty));
  const pct = t.fg("textDim", `${Math.round(ratio * 100)}%`);
  return `${bar} ${pct}`;
}

function statusIcon(status: TodoItem["status"]): string {
  const t = currentTheme;
  const icon = STATUS_ICONS[status] ?? "?";

  switch (status) {
    case "completed":
      return t.fg("success", icon);
    case "in-progress":
      return t.fg("warning", icon);
    default:
      return t.fg("textMuted", icon);
  }
}

function formatTitle(todo: TodoItem): string {
  const t = currentTheme;

  switch (todo.status) {
    case "completed":
      // 删除线 + dim — chalk 没有 strikethrough token，直接用 chalk
      return t.dim(t.fg("textMuted", todo.title));
    case "in-progress":
      return t.boldFg("warning", todo.title);
    default:
      return t.fg("textDim", todo.title);
  }
}

/**
 * 更新（或清除）todo widget。
 */
export function updateTodoWidget(
  state: TodoStateManager,
  ctx: ExtensionContext,
): void {
  const todos = state.read();

  // 列表为空 → 移除 widget
  if (todos.length === 0) {
    ctx.ui.setWidget(TODO_WIDGET_ID, undefined);
    return;
  }

  ctx.ui.setWidget(TODO_WIDGET_ID, (_tui, _theme) => {
    // 每次 render 时重新读取状态（可能已变更）
    const currentTodos = state.read();
    if (currentTodos.length === 0) {
      // 延迟清除（setWidget 回调内不能再次 setWidget）
      setTimeout(() => ctx.ui.setWidget(TODO_WIDGET_ID, undefined), 0);
      return { render: () => [], invalidate: () => {} };
    }

    const stats: TodoStats = state.getStats();
    const t = currentTheme;

    return {
      render(width: number) {
        const lines: string[] = [];

        // ── 标题行：计划进度 ──
        const header =
          t.fg("accent", " 📋 任务计划 ") +
          t.fg("textDim", `· ${stats.completed}/${stats.total}  `);
          // renderProgressBar(stats.completed, stats.total);
        lines.push(truncateToWidth(header, width));

        // ── Todo 条目 ──
        for (const todo of currentTodos) {
          const icon = statusIcon(todo.status);
          const id = t.fg("accent", `${todo.id}.`);
          const title = formatTitle(todo);
          const line = `  ${icon} ${id} ${title}`;
          lines.push(truncateToWidth(line, width));
        }

        return lines;
      },
      invalidate: () => {},
    };
  });
}

/** 清除 widget */
export function clearTodoWidget(ctx: ExtensionContext): void {
  ctx.ui.setWidget(TODO_WIDGET_ID, undefined);
}
