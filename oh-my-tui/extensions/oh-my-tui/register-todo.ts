/**
 * 注册 Todo 任务追踪（工具 + Widget + 事件联动）
 *
 * 架构：
 * - manage_todo_list 工具：LLM 通过 read/write 管理任务列表
 * - omt:todos widget：编辑器上方实时显示任务进度
 * - session 持久化：通过 tool result details 重建状态
 * - 自动清除：全部完成后 2 秒自动移除 widget
 * - WorkingMessage 联动：在 spinner 消息中显示 todo 进度
 *
 * 参考 pi-archimedes/todo，去除 bus 依赖，使用 pi.events 替代。
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { TodoStateManager } from "../../src/components/todo/state-manager.js";
import { createManageTodoListTool } from "../../src/components/todo/todo-tool.js";
import {
  updateTodoWidget,
  clearTodoWidget,
  TODO_WIDGET_ID,
} from "../../src/components/todo/todo-widget.js";

/** pi.events 通道名，供未来 subagent 扩展使用 */
export const TODOS_UPDATE_CHANNEL = "omt:todos:update";
export const TODOS_CLEAR_CHANNEL = "omt:todos:clear";

export interface TodoState {
  manager: TodoStateManager;
}

export function registerTodo(pi: ExtensionAPI): TodoState {
  const manager = new TodoStateManager();
  let currentCtx: ExtensionContext | undefined;

  /** 刷新 widget + 广播事件 */
  const refresh = () => {
    if (currentCtx) {
      updateTodoWidget(manager, currentCtx);
    }
    // 广播到 pi.events（未来 subagent 可订阅）
    try {
      pi.events.emit(TODOS_UPDATE_CHANNEL, {
        source: "main",
        todos: manager.read(),
      });
    } catch {
      // 忽略
    }
  };

  // ── 从 session 重建状态 ──────────────────────────────────────────────

  const reconstruct = (ctx: ExtensionContext) => {
    currentCtx = ctx;
    manager.loadFromSession(ctx);

    if (ctx.mode === "tui") {
      updateTodoWidget(manager, ctx);
    }
  };

  pi.on("session_start", async (_event, ctx) => reconstruct(ctx));
  pi.on("session_tree", async (_event, ctx) => reconstruct(ctx));

  // ── 保持 ctx 引用最新 ────────────────────────────────────────────────

  pi.on("turn_start", async (_event, ctx) => {
    currentCtx = ctx;
  });

  pi.on("turn_end", async (_event, ctx) => {
    currentCtx = ctx;
    if (ctx.mode === "tui") {
      updateTodoWidget(manager, ctx);
    }
  });

  // ── WorkingMessage 联动 ──────────────────────────────────────────────
  // 当 SummaryPanel 没有活跃工具时，在 spinner 消息中显示 todo 进度

  pi.on("agent_start", async (_event, ctx) => {
    currentCtx = ctx;
  });

  // ── 清理 ─────────────────────────────────────────────────────────────

  pi.on("session_shutdown", () => {
    manager.cancelAutoClear();

    if (currentCtx) {
      clearTodoWidget(currentCtx);
    }

    try {
      pi.events.emit(TODOS_CLEAR_CHANNEL, { source: "main" });
    } catch {
      // 忽略
    }

    currentCtx = undefined;
  });

  // ── 注册工具 ─────────────────────────────────────────────────────────

  const tool = createManageTodoListTool(manager, refresh);
  pi.registerTool(tool);

  // ── 注册 /omt:todos 命令 ─────────────────────────────────────────────

  pi.registerCommand("omt:todos", {
    description: "oh-my-tui: 任务列表（切换显示 / clear 清除）",
    handler: async (args, ctx) => {
      currentCtx = ctx;

      if (args?.trim().toLowerCase() === "clear") {
        manager.clear();
        clearTodoWidget(ctx);
        ctx.ui.notify("Todo 列表已清除", "info");
        return;
      }

      const todos = manager.read();
      if (todos.length === 0) {
        ctx.ui.notify(
          "暂无 todo。LLM 在处理复杂任务时会自动创建。",
          "info",
        );
      } else {
        updateTodoWidget(manager, ctx);
        const stats = manager.getStats();
        ctx.ui.notify(
          `${stats.completed}/${stats.total} 完成`,
          "info",
        );
      }
    },
  });

  // ── 注册快捷键 Ctrl+Shift+T ──────────────────────────────────────────

  pi.registerShortcut("ctrl+shift+t", {
    description: "oh-my-tui: 切换 Todo 列表 widget",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      currentCtx = ctx;

      const todos = manager.read();
      if (todos.length === 0) {
        ctx.ui.notify("暂无 todo", "info");
        return;
      }

      // 切换：如果 widget 已显示则清除，否则显示
      // 简单实现：总是刷新显示（setWidget 是幂等的）
      updateTodoWidget(manager, ctx);
      const stats = manager.getStats();
      ctx.ui.notify(
        `📋 ${stats.completed}/${stats.total} 完成`,
        "info",
      );
    },
  });

  return { manager };
}
