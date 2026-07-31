/**
 * 注册 Widgets（摘要面板 + agent 事件联动）
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  SummaryPanelComponent,
  summarizeArgs,
} from "../../src/components/panes/summary-panel.js";

export interface WidgetState {
  summaryPanel: SummaryPanelComponent | undefined;
  activeCtx: any;
}

export function registerWidgets(pi: ExtensionAPI): WidgetState {
  const state: WidgetState = {
    summaryPanel: undefined,
    activeCtx: undefined,
  };

  const mountSummaryWidget = (ctx: any): void => {
    ctx.ui.setWidget(
      "omt:summary",
      (_tui: unknown, _theme: unknown) => state.summaryPanel!,
      { placement: "aboveEditor" },
    );
  };

  pi.on("session_start", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;

    // 初始化执行摘要面板
    state.summaryPanel = new SummaryPanelComponent(() => {
      return;
      
      if (!state.activeCtx) return;
      const running = state.summaryPanel?.getCurrentRunning();
      const completed = state.summaryPanel?.getState().completedCount ?? 0;
      if (running) {
        const summary = summarizeArgs(running.toolName, running.args);
        const msg = summary
          ? `执行中 · ${running.toolName} ${summary} · ${completed} 次操作`
          : `执行中 · ${running.toolName} · ${completed} 次操作`;
        state.activeCtx.ui.setWorkingMessage(msg);
      } else if (completed > 0) {
        state.activeCtx.ui.setWorkingMessage(`执行中 · ${completed} 次操作`);
      } else {
        state.activeCtx.ui.setWorkingMessage("Working…");
      }
    });

    mountSummaryWidget(ctx);
  });

  // ── Agent 事件生命周期 ──────────────────────────────────────────────────

  // 缓存 tool call args
  const toolCallArgs = new Map<string, Record<string, unknown>>();

  pi.on("agent_start", async (_event, ctx) => {
    state.summaryPanel?.reset();
    if (ctx.mode !== "tui") return;

    state.activeCtx = ctx;
    mountSummaryWidget(ctx);

    // 使用 pi 原生低频动画。固定单列宽度，避免布局抖动；
    // requestRender 由 pi 合帧并进行行级差分，不额外刷新流式内容。
    ctx.ui.setWorkingIndicator({
      frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"].map(
        (frame) => ctx.ui.theme.fg("accent", frame),
      ),
      intervalMs: 120,
    });

    ctx.ui.setWorkingMessage("Working…");
  });

  pi.on("tool_execution_start", async (event, _ctx) => {
    const args = event.args as Record<string, unknown>;
    toolCallArgs.set(event.toolCallId, args);
    state.summaryPanel?.startTool(event.toolName, args);
  });

  pi.on("tool_execution_end", async (event, _ctx) => {
    const args = toolCallArgs.get(event.toolCallId) ?? {};
    toolCallArgs.delete(event.toolCallId);
    state.summaryPanel?.endTool(
      event.toolName,
      args,
      event.result,
      event.isError,
    );
  });

  pi.on("agent_end", async (_event, ctx) => {
    state.summaryPanel?.finishAgent();

    if (ctx.mode === "tui") {
      ctx.ui.setWidget("omt:summary", undefined);
      ctx.ui.setWorkingMessage();
      ctx.ui.setWorkingIndicator();
      ctx.ui.notify("操作完成，按 Ctrl+Shift+S 查看摘要面板", "info");
    }

    state.activeCtx = undefined;
  });

  // 清理
  pi.on("session_shutdown", () => {
    state.summaryPanel = undefined;
    state.activeCtx = undefined;
  });

  return state;
}
