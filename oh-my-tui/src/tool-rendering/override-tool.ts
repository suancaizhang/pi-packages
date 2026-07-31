/**
 * 工具覆盖辅助函数 — 封装 monkey-patch hack
 *
 * 将 `as unknown as Record<string, unknown>` 类型断言集中到此处，
 * 加入运行时校验，使 hack 可控且在 pi 升级时容易定位问题。
 */

import type { ExtensionAPI, ToolDefinition } from "@earendil-works/pi-coding-agent";

interface RenderTheme {
  fg(color: string, text: string): string;
  bold(text: string): string;
}

/**
 * pi 传入的 ToolRenderContext 类型简化版（仅依赖以下字段）。
 * 当下游需要时才使用，无 context 时 renderer 应限制行为降级。
 */
export interface RendererContext {
  args: Record<string, unknown>;
  toolCallId: string;
  invalidate: () => void;
  state: Record<string, unknown>;
  executionStarted: boolean;
  argsComplete: boolean;
  isPartial: boolean;
  expanded: boolean;
  isError: boolean;
  cwd: string;
}

type RenderCallFn = (
  args: Record<string, unknown>,
  theme: RenderTheme,
  context?: RendererContext,
) => unknown;
type RenderResultFn = (
  result: Record<string, unknown>,
  options: { expanded?: boolean; isPartial?: boolean },
  theme: RenderTheme,
  context?: RendererContext,
) => unknown;

export interface ToolRenderOverrides {
  renderCall?: RenderCallFn;
  renderResult?: RenderResultFn;
}

/**
 * 覆盖内置工具的 renderCall/renderResult。
 *
 * 安全性：
 * - 如果 toolFactory 返回的对象不可写（Object.isFrozen），打印警告并跳过
 * - 如果覆盖字段赋值后检测不一致，打印警告
 *
 * @param pi - ExtensionAPI 实例
 * @param toolFactory - 创建内置工具的工厂函数（如 createReadTool）
 * @param factoryArgs - 工厂函数参数
 * @param overrides - 要覆盖的 render 方法
 * @returns 是否成功注册
 */
export function overrideTool(
  pi: ExtensionAPI,
  toolFactory: (...args: any[]) => unknown,
  factoryArgs: unknown[],
  overrides: ToolRenderOverrides,
): boolean {
  let tool: Record<string, unknown>;

  try {
    tool = toolFactory(...factoryArgs) as Record<string, unknown>;
  } catch (err) {
    console.warn(`[oh-my-tui] overrideTool: toolFactory 执行失败:`, err);
    return false;
  }

  if (!tool || typeof tool !== "object") {
    console.warn(`[oh-my-tui] overrideTool: toolFactory 返回了非对象值`);
    return false;
  }

  // 检查是否被冻结
  if (Object.isFrozen(tool)) {
    console.warn(
      `[oh-my-tui] overrideTool: 工具对象已被冻结 (name=${tool.name})，无法覆盖 render 方法。` +
      `pi 可能已升级，请检查 registerToolRenderer API。`,
    );
    return false;
  }

  // 应用覆盖
  if (overrides.renderCall) {
    tool.renderCall = overrides.renderCall;
  }
  if (overrides.renderResult) {
    tool.renderResult = overrides.renderResult;
  }

  // 验证赋值成功
  if (overrides.renderCall && tool.renderCall !== overrides.renderCall) {
    console.warn(`[oh-my-tui] overrideTool: renderCall 赋值不一致 (name=${tool.name})`);
    return false;
  }
  if (overrides.renderResult && tool.renderResult !== overrides.renderResult) {
    console.warn(`[oh-my-tui] overrideTool: renderResult 赋值不一致 (name=${tool.name})`);
    return false;
  }

  try {
    pi.registerTool(tool as unknown as ToolDefinition);
  } catch (err) {
    console.warn(`[oh-my-tui] overrideTool: registerTool 失败 (name=${tool.name}):`, err);
    return false;
  }

  return true;
}
