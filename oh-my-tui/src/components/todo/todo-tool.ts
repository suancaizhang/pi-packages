/**
 * manage_todo_list 工具定义
 *
 * 参考 pi-archimedes/todo 的 tool.ts，适配 oh-my-tui：
 * - 去除 @pi-archimedes/core/bus 依赖，改用 pi.events
 * - renderCall / renderResult 使用 pi 内建 Theme（API 要求）
 * - 工具描述引导 LLM 在复杂任务中主动使用
 */

import { StringEnum } from "@earendil-works/pi-ai";
import type {
  AgentToolResult,
  ExtensionContext,
  Theme,
  ToolRenderResultOptions,
} from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type, type Static } from "typebox";
import type { TodoStateManager } from "./state-manager.js";
import { STATUS_ICONS, type TodoDetails } from "./types.js";

// ── Schema ────────────────────────────────────────────────────────────────

const TodoItemSchema = Type.Object({
  id: Type.Number({
    description: "唯一标识，从 1 开始递增",
  }),
  title: Type.String({
    description: "简洁的动作导向标签（3-7 词），显示在 UI 中",
  }),
  description: Type.String({
    description:
      "详细上下文、需求或实现备注。包含文件路径、具体方法或验收标准。",
  }),
  status: StringEnum(["not-started", "in-progress", "completed"] as const, {
    description:
      "not-started: 未开始 | in-progress: 进行中（可并行多个） | completed: 已完成",
  }),
});

export const ManageTodoListParams = Type.Object({
  operation: StringEnum(["write", "read"] as const, {
    description:
      "write: 用完整列表替换当前 todo。read: 读取当前列表。写入时必须提供完整列表，不支持增量更新。",
  }),
  todoList: Type.Optional(
    Type.Array(TodoItemSchema, {
      description:
        "完整的 todo 数组（write 必填，read 忽略）。必须包含所有条目。",
    }),
  ),
});

export type ManageTodoListInput = Static<typeof ManageTodoListParams>;

// ── 工具描述 ──────────────────────────────────────────────────────────────

const TOOL_DESCRIPTION = `管理结构化 todo 列表，追踪编码会话中的任务进度。在复杂多步骤工作中频繁使用此工具。

何时使用：
- 复杂多步骤任务需要规划和追踪
- 用户提供多个任务（编号、逗号分隔）
- 收到需要多步骤的新指令后
- 开始任何 todo 之前（标记为 in-progress）
- 完成每个 todo 后立即标记 completed
- 将大任务拆解为可执行的小步骤

何时不用：
- 单步即可完成的简单任务
- 纯对话/信息查询
- 仅读取文件或简单搜索

关键工作流：
1. 写入 todo 列表，规划具体可执行的条目
2. 开始前标记 in-progress
3. 执行该 todo 的工作
4. 完成后立即标记 completed
5. 继续下一个

状态说明：
- not-started: 未开始
- in-progress: 进行中（可并行多个）
- completed: 已完成

重要：完成即标记，不要批量更新。全部完成后列表会自动清除。`;

// ── 工具工厂 ──────────────────────────────────────────────────────────────

export function createManageTodoListTool(
  state: TodoStateManager,
  onUpdate: () => void,
) {
  return {
    name: "manage_todo_list",
    label: "Todo List",
    description: TOOL_DESCRIPTION,
    promptSnippet:
      "管理结构化 todo 列表，追踪多步骤任务的规划和进度",
    promptGuidelines: [
      "在开始复杂多步骤任务时，使用 manage_todo_list 规划任务列表。",
      "每完成一个 todo 条目，立即使用 manage_todo_list 标记为 completed，不要批量更新。",
    ],
    parameters: ManageTodoListParams,

    async execute(
      _toolCallId: string,
      params: ManageTodoListInput,
      _signal: AbortSignal | undefined,
      _onStreamUpdate: undefined,
      _ctx: ExtensionContext,
    ) {
      // ── read ──
      if (params.operation === "read") {
        const todos = state.read();
        return {
          content: [
            {
              type: "text" as const,
              text: todos.length
                ? JSON.stringify(todos, null, 2)
                : "暂无 todo。使用 write 操作创建列表。",
            },
          ],
          details: { operation: "read", todos } as TodoDetails,
        };
      }

      // ── write ──
      const todoList = params.todoList;
      if (!todoList || !Array.isArray(todoList)) {
        return {
          content: [
            {
              type: "text" as const,
              text: "错误：write 操作需要 todoList 参数。",
            },
          ],
          details: {
            operation: "write",
            todos: state.read(),
            error: "todoList 必填",
          } as TodoDetails,
        };
      }

      const validation = state.validate(todoList);
      if (!validation.valid) {
        return {
          content: [
            {
              type: "text" as const,
              text: `校验失败：\n${validation.errors.map((e) => `  - ${e}`).join("\n")}`,
            },
          ],
          details: {
            operation: "write",
            todos: state.read(),
            error: validation.errors.join("; "),
          } as TodoDetails,
        };
      }

      state.write(todoList);
      onUpdate();

      const stats = state.getStats();
      const todos = state.read();

      let message = `Todo 已更新。${stats.completed}/${stats.total} 完成。请继续使用 todo 列表追踪进度。`;

      if (todoList.length < 3) {
        message += `\n\n提示：列表少于 3 项，此任务可能不需要 todo 列表。`;
      }

      return {
        content: [{ type: "text" as const, text: message }],
        details: { operation: "write", todos } as TodoDetails,
      };
    },

    // ── 自定义渲染 ──────────────────────────────────────────────────────

    renderCall(args: ManageTodoListInput, theme: Theme) {
      let text = theme.fg("toolTitle", theme.bold("manage_todo_list "));
      text += theme.fg("muted", args.operation);

      if (args.operation === "write" && args.todoList) {
        const count = args.todoList.length;
        text += theme.fg("dim", ` (${count} 项)`);
      }

      return new Text(text, 0, 0);
    },

    renderResult(
      result: AgentToolResult<TodoDetails | undefined>,
      { expanded }: ToolRenderResultOptions,
      theme: Theme,
    ) {
      const details = result.details;

      if (!details) {
        const first = result.content[0];
        return new Text(
          first && "text" in first ? first.text : "",
          0, 0,
        );
      }

      if (details.error) {
        return new Text(theme.fg("error", `✗ ${details.error}`), 0, 0);
      }

      const todos = details.todos;
      const completed = todos.filter(t => t.status === "completed").length;
      const inProgress = todos.filter(t => t.status === "in-progress").length;
      const total = todos.length;
      const allDone = total > 0 && completed === total;

      if (total === 0) {
        return new Text(theme.fg("dim", "暂无 todo"), 0, 0);
      }

      // ── 标题行 ──
      let text: string;
      if (allDone) {
        text = theme.fg("success", "✓ ") + theme.bold("全部完成 ")
          + theme.fg("muted", `· ${total} 项`);
      } else if (inProgress > 0) {
        text = theme.fg("warning", "▶ ") + theme.fg("muted", `执行中 ${completed}/${total}`);
      } else {
        text = theme.fg("accent", "📋 ") + theme.fg("muted", `任务规划 · ${total} 项`);
      }

      // ── 进度条（折叠/展开都显示） ──
      const barWidth = 10;
      const ratio = completed / total;
      const filled = Math.round(ratio * barWidth);
      const bar = theme.fg("success", "█".repeat(filled))
        + theme.fg("dim", "░".repeat(barWidth - filled));
      text += `· ${bar} ${theme.fg("dim", `${Math.round(ratio * 100)}%`)}`;

      // ── 展开模式：显示完整列表 ──
      if (expanded) {
        for (const todo of todos) {
          const iconChar = STATUS_ICONS[todo.status] ?? "?";
          let icon: string;
          let title: string;

          switch (todo.status) {
            case "completed":
              icon = theme.fg("success", iconChar);
              title = theme.fg("dim", theme.strikethrough(todo.title));
              break;
            case "in-progress":
              icon = theme.fg("warning", iconChar);
              title = theme.bold(theme.fg("warning", todo.title));
              break;
            default:
              icon = theme.fg("dim", iconChar);
              title = theme.fg("muted", todo.title);
          }

          text += `\n  ${icon} ${theme.fg("accent", `${todo.id}.`)} ${title}`;

          // 当前执行项显示 description
          if (todo.status === "in-progress" && todo.description) {
            const desc = todo.description.length > 50
              ? todo.description.slice(0, 50) + "…"
              : todo.description;
            text += `\n    ${theme.fg("dim", "⎿ " + desc)}`;
          }
        }
      } else {
        // 折叠模式：显示统计摘要
        const notStarted = total - completed - inProgress;
        const parts: string[] = [];
        if (inProgress > 0) parts.push(`${inProgress} 进行中`);
        if (notStarted > 0) parts.push(`${notStarted} 待开始`);
        if (parts.length > 0) {
          text += `\n  ${theme.fg("dim", parts.join(" · "))}`;
        }
        if (total > 3) {
          const current = todos.find(t => t.status === "in-progress");
          if (current) {
            text += `\n  ${theme.fg("dim", "当前: " + current.title)}`;
          }
        }
      }

      return new Text(text, 0, 0);
    },
  };
}
