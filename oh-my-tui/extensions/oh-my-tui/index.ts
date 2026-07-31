/**
 * oh-my-tui — pi 扩展入口（Kimi Code 风格外观）
 *
 * 职责仅为组合调用各 registrar 模块：
 *   - register-chrome: Footer + Header（欢迎页）+ 事件订阅
 *   - register-widgets: 摘要面板 + agent 事件联动
 *   - register-todo: 任务追踪（manage_todo_list 工具 + widget）
 *   - register-commands: /omt: 命令 + 快捷键
 *   - tool-rendering: 工具输出渲染增强 + 思考标签
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  registerToolRendering,
  DEFAULT_TOOL_RENDER_CONFIG,
  type ToolRenderConfig,
} from "../../src/tool-rendering/index.js";
import { registerChrome } from "./register-chrome.js";
import { registerWidgets } from "./register-widgets.js";
import { registerCommands, registerShortcuts } from "./register-commands.js";
import { registerTurnStatus } from "./register-turn-status.js";
import { registerTodo } from "./register-todo.js";

export default function (pi: ExtensionAPI) {
  // ── 工具渲染配置 ──────────────────────────────────────────────────────────
  let toolRenderConfig: ToolRenderConfig = { ...DEFAULT_TOOL_RENDER_CONFIG };
  const getToolRenderConfig = (): ToolRenderConfig => toolRenderConfig;
  const setToolRenderConfig = (config: ToolRenderConfig): void => {
    toolRenderConfig = config;
  };

  // ── 注册工具输出渲染增强 + 思考标签 ────────────────────────────────────────
  registerToolRendering(pi, getToolRenderConfig);

  // ── 注册 Chrome（Footer + Header + 事件订阅）──────────────────────────────
  const chromeState = registerChrome(pi);

  // ── 注册 turn 状态段（V1 · ADR-0020）─────────────────────────────────────
  registerTurnStatus(pi);

  // ── 注册 Widgets（摘要面板 + agent 事件）───────────────────────────────────
  const widgetState = registerWidgets(pi);

  // ── 注册 Todo 任务追踪（工具 + widget + 命令 + 快捷键）────────────────────
  registerTodo(pi);

  // ── 注册命令 + 快捷键 ─────────────────────────────────────────────────────
  registerCommands(pi, chromeState, widgetState, getToolRenderConfig, setToolRenderConfig);
  registerShortcuts(pi, chromeState, widgetState);
}
