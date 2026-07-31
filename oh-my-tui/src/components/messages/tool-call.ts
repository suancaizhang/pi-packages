/**
 * ToolCallComponent — renders a tool invocation entry in the transcript.
 *
 * 布局（collapsed）:
 *   <icon> <toolName> <duration> <summary>
 * 布局（expanded）:
 *   <icon> <toolName> <duration>
 *     Args:
 *       key: value
 *     Output:
 *       <output lines>
 *
 * 运行中（status === "running"）:
 *   - icon 使用 spinner 帧（外部 tick 驱动，见 nextSpinnerFrame）
 *   - duration 显示实时 elapsed（Date.now - startedAt），精度 100ms
 * 完成后（status === "done" | "error"）:
 *   - icon 使用 ✓ / ✗
 *   - duration 停在最终耗时（若未显式传入，使用 stop 时刻的 elapsed）
 */

import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import { MESSAGE_INDENT } from "../../utils/constants.js";

export type ToolCallStatus = "running" | "done" | "error";

/** 12fps 的 Braille spinner 帧，与 WorkingIndicatorComponent 保持一致 */
const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface ToolCallOptions {
  toolName: string;
  /** 简短摘要（如 bash 的命令截断、read 的文件名）*/
  summary?: string;
  /** 结构化参数，expanded 时以 key: value 形式展示 */
  args?: Record<string, unknown>;
  /** 工具输出，expanded 时展示 */
  output?: string;
  status?: ToolCallStatus;
  expanded?: boolean;
  /** 起始时间戳（默认 Date.now()），用于计算 duration */
  startedAt?: number;
  /** 显式 duration（ms）。若未提供，running 时用 now-startedAt，结束时会自动固化 */
  durationMs?: number;
}

/** 格式化 duration：<1s 显示 ms，其余保留 1 位小数 s */
function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** 将 args 值序列化为一行可读文本（避免超长 JSON 塞爆行）*/
function formatArgValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null || value === undefined) return String(value);
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export class ToolCallComponent implements Component {
  private toolName: string;
  private summary: string;
  private args: Record<string, unknown> | undefined;
  private output: string;
  private status: ToolCallStatus;
  private expanded: boolean;
  private startedAt: number;
  private explicitDuration: number | undefined;
  /** 固化的最终 duration（status 从 running 切走时写入）*/
  private finalDuration: number | undefined;
  private frameIndex = 0;
  private renderCache: { width: number; lines: string[] } | undefined;

  constructor(opts: ToolCallOptions) {
    this.toolName = opts.toolName;
    this.summary = opts.summary ?? "";
    this.args = opts.args;
    this.output = opts.output ?? "";
    this.status = opts.status ?? "running";
    this.expanded = opts.expanded ?? false;
    this.startedAt = opts.startedAt ?? Date.now();
    this.explicitDuration = opts.durationMs;
    if (this.status !== "running") {
      this.finalDuration = this.explicitDuration ?? Date.now() - this.startedAt;
    }
  }

  update(opts: Partial<ToolCallOptions>): void {
    if (opts.toolName !== undefined) this.toolName = opts.toolName;
    if (opts.summary !== undefined) this.summary = opts.summary;
    if (opts.args !== undefined) this.args = opts.args;
    if (opts.output !== undefined) this.output = opts.output;
    if (opts.durationMs !== undefined) this.explicitDuration = opts.durationMs;
    if (opts.startedAt !== undefined) this.startedAt = opts.startedAt;

    if (opts.status !== undefined && opts.status !== this.status) {
      const wasRunning = this.status === "running";
      this.status = opts.status;
      // running → done/error 时固化 duration
      if (wasRunning && this.status !== "running") {
        this.finalDuration = this.explicitDuration ?? Date.now() - this.startedAt;
      }
      // done/error → running 时清空（罕见，比如重试）
      if (!wasRunning && this.status === "running") {
        this.finalDuration = undefined;
        this.startedAt = opts.startedAt ?? Date.now();
      }
    }

    if (opts.expanded !== undefined) this.expanded = opts.expanded;
    this.renderCache = undefined;
  }

  toggleExpanded(): void {
    this.expanded = !this.expanded;
    this.renderCache = undefined;
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  /** 是否处于 running 状态，供 controller 判断是否需要 tick */
  isRunning(): boolean {
    return this.status === "running";
  }

  /**
   * 推进 spinner 一帧。running 时应由外部（TranscriptController tick）调用；
   * 非 running 时无副作用。
   */
  nextSpinnerFrame(): void {
    if (this.status !== "running") return;
    this.frameIndex = (this.frameIndex + 1) % SPINNER_FRAMES.length;
    this.renderCache = undefined;
  }

  private statusIcon(): string {
    switch (this.status) {
      case "running":
        return currentTheme.fg("primary", SPINNER_FRAMES[this.frameIndex] ?? "⠋");
      case "done":
        return currentTheme.fg("success", "✓");
      case "error":
        return currentTheme.fg("error", "✗");
    }
  }

  private chevron(): string {
    if (!this.hasDetails()) return " ";
    return this.expanded
      ? currentTheme.fg("textDim", "▾")
      : currentTheme.fg("textDim", "▸");
  }

  /** 是否有可展开的内容 */
  private hasDetails(): boolean {
    if (this.output.length > 0) return true;
    if (this.args !== undefined && Object.keys(this.args).length > 0) return true;
    return false;
  }

  /** 当前应展示的 duration（ms），未开始不显示 */
  private currentDurationMs(): number | undefined {
    if (this.status === "running") {
      return this.explicitDuration ?? Date.now() - this.startedAt;
    }
    return this.finalDuration ?? this.explicitDuration;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    // running 时不缓存（duration 每帧变化）
    if (this.status !== "running" && this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];

    // ── Header 行 ─────────────────────────────────────────────────────
    const icon = this.statusIcon();
    const chev = this.chevron();
    const name = currentTheme.boldFg("roleTool", this.toolName);

    const durationMs = this.currentDurationMs();
    const durationPart =
      durationMs !== undefined && durationMs > 0
        ? " " + currentTheme.fg("textMuted", `(${formatDuration(durationMs)})`)
        : "";

    const summaryPart =
      this.summary.length > 0
        ? " " + currentTheme.fg("textMuted", this.summary)
        : "";

    const prefix = chev + " " + icon + " ";
    const headerFull = prefix + name + durationPart + summaryPart;
    lines.push(truncateToWidth(headerFull, safeWidth, "…"));

    // ── 展开区 ────────────────────────────────────────────────────────
    if (this.expanded) {
      const indent = MESSAGE_INDENT + "  ";
      const innerIndent = indent + "  ";
      const indentWidth = visibleWidth(indent);
      const innerIndentWidth = visibleWidth(innerIndent);
      const contentWidth = Math.max(1, safeWidth - indentWidth);
      const innerWidth = Math.max(1, safeWidth - innerIndentWidth);

      // Args block
      if (this.args !== undefined && Object.keys(this.args).length > 0) {
        lines.push(indent + currentTheme.fg("textMuted", "Args:"));
        for (const [key, value] of Object.entries(this.args)) {
          const k = currentTheme.fg("textDim", key + ":");
          const v = currentTheme.fg("text", formatArgValue(value));
          lines.push(innerIndent + truncateToWidth(k + " " + v, innerWidth, "…"));
        }
      }

      // Output block
      if (this.output.length > 0) {
        if (this.args !== undefined && Object.keys(this.args).length > 0) {
          lines.push(indent + currentTheme.fg("textMuted", "Output:"));
          for (const rawLine of this.output.split("\n")) {
            const colored = currentTheme.fg("textDim", rawLine);
            lines.push(innerIndent + truncateToWidth(colored, innerWidth, "…"));
          }
        } else {
          // 无 args 时保持旧布局：output 直接 indent 一层
          for (const rawLine of this.output.split("\n")) {
            const colored = currentTheme.fg("textDim", rawLine);
            lines.push(indent + truncateToWidth(colored, contentWidth, "…"));
          }
        }
      }
    }

    // 只在非 running 时缓存
    if (this.status !== "running") {
      this.renderCache = { width: safeWidth, lines };
    }
    return lines;
  }
}
