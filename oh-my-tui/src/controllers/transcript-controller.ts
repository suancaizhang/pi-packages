/**
 * TranscriptController — 管理 transcript 条目并映射到 Component 实例
 *
 * 参考 Kimi Code:
 *   - kimi-tui.ts: appendTranscriptEntry / transcriptEntries
 *   - controllers/streaming-ui.ts: streaming state + updateContent
 *
 * 用法：
 *   const tc = new TranscriptController(() => tui.requestRender());
 *   const container = tc.container;
 *
 *   tc.addUserMessage("Hello");
 *   const asst = tc.beginAssistantMessage();
 *   asst.append("Hello ");
 *   asst.append("world!");
 *   asst.finish();
 *
 *   const tool = tc.beginToolCall("bash", { args: { command: "ls -la" } });
 *   tool.update({ output: "...", status: "done" });
 *
 * ── Ticker ───────────────────────────────────────────────────────────────
 *  存在 running 状态的 ToolCall 时，controller 会以 80ms 频率推进 spinner 帧
 *  并 requestRender()。所有 tool call 结束后 ticker 自动停止，避免空转。
 */

import { Container } from "@earendil-works/pi-tui";
import { UserMessageComponent } from "../components/messages/user-message.js";
import { AssistantMessageComponent } from "../components/messages/assistant-message.js";
import { SystemMessageComponent } from "../components/messages/system-message.js";
import { ErrorMessageComponent } from "../components/messages/error-message.js";
import {
  ToolCallComponent,
  type ToolCallStatus,
} from "../components/messages/tool-call.js";

/** spinner tick 频率，与 WorkingIndicatorComponent 保持一致 */
const TICK_INTERVAL_MS = 80;

export interface ToolCallHandle {
  update(opts: {
    summary?: string;
    args?: Record<string, unknown>;
    output?: string;
    status?: ToolCallStatus;
    durationMs?: number;
  }): void;
}

export interface AssistantMessageHandle {
  /** 追加一段流式文本 */
  append(chunk: string): void;
  /** 标记消息完成（关闭 streaming 光标）*/
  finish(): void;
}

export interface BeginToolCallOptions {
  summary?: string;
  args?: Record<string, unknown>;
}

export class TranscriptController {
  readonly container: Container = new Container();
  private onRender: () => void;

  /** 追踪所有仍在 running 的 ToolCallComponent，用于 ticker 决策 */
  private runningTools = new Set<ToolCallComponent>();
  private tickTimer: ReturnType<typeof setInterval> | undefined;

  constructor(onRender: () => void) {
    this.onRender = onRender;
  }

  // ── 用户消息 ────────────────────────────────────────────────────────
  addUserMessage(text: string): void {
    const component = new UserMessageComponent(text);
    this.container.addChild(component);
    this.onRender();
  }

  // ── 助手消息 ────────────────────────────────────────────────────────
  beginAssistantMessage(): AssistantMessageHandle {
    const component = new AssistantMessageComponent(true);
    component.setStreaming(true);
    this.container.addChild(component);
    let accumulated = "";

    return {
      append: (chunk: string) => {
        accumulated += chunk;
        component.updateContent(accumulated);
        this.onRender();
      },
      finish: () => {
        component.updateContent(accumulated);
        component.setStreaming(false);
        this.onRender();
      },
    };
  }

  addAssistantMessage(text: string): void {
    const handle = this.beginAssistantMessage();
    handle.append(text);
    handle.finish();
  }

  // ── 系统 / 错误消息 ─────────────────────────────────────────────────
  addSystemMessage(text: string): void {
    const component = new SystemMessageComponent(text);
    this.container.addChild(component);
    this.onRender();
  }

  addErrorMessage(text: string): void {
    const component = new ErrorMessageComponent(text);
    this.container.addChild(component);
    this.onRender();
  }

  // ── 工具调用 ────────────────────────────────────────────────────────
  beginToolCall(
    toolName: string,
    summaryOrOptions: string | BeginToolCallOptions = "",
  ): ToolCallHandle {
    const opts: BeginToolCallOptions =
      typeof summaryOrOptions === "string"
        ? { summary: summaryOrOptions }
        : summaryOrOptions;

    const component = new ToolCallComponent({
      toolName,
      summary: opts.summary,
      args: opts.args,
      status: "running",
    });
    this.container.addChild(component);
    this.registerRunning(component);
    this.onRender();

    return {
      update: (updateOpts) => {
        component.update(updateOpts);
        if (!component.isRunning()) {
          this.runningTools.delete(component);
          this.maybeStopTicker();
        }
        this.onRender();
      },
    };
  }

  // ── 通用 ────────────────────────────────────────────────────────────
  clear(): void {
    this.container.clear();
    this.runningTools.clear();
    this.maybeStopTicker();
    this.onRender();
  }

  invalidateAll(): void {
    this.container.invalidate();
    this.onRender();
  }

  /** 停止 ticker，供扩展 unload 时调用 */
  dispose(): void {
    this.runningTools.clear();
    this.maybeStopTicker();
  }

  // ── Ticker 内部管理 ─────────────────────────────────────────────────
  private registerRunning(tool: ToolCallComponent): void {
    this.runningTools.add(tool);
    if (this.tickTimer === undefined) {
      this.tickTimer = setInterval(() => this.tick(), TICK_INTERVAL_MS);
    }
  }

  private maybeStopTicker(): void {
    if (this.runningTools.size === 0 && this.tickTimer !== undefined) {
      clearInterval(this.tickTimer);
      this.tickTimer = undefined;
    }
  }

  private tick(): void {
    // 清理已完成但还未通过 update 通知的（防御性）
    for (const tool of this.runningTools) {
      if (!tool.isRunning()) {
        this.runningTools.delete(tool);
        continue;
      }
      tool.nextSpinnerFrame();
    }
    if (this.runningTools.size === 0) {
      this.maybeStopTicker();
      return;
    }
    this.onRender();
  }
}
