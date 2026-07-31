/**
 * SummaryPanel — 执行摘要 widget 组件
 *
 * 在 Pi TUI 编辑区上方渲染实时执行摘要：
 * - 执行期间显示工具调用状态与操作次数
 * - 连续同类 tool 合并显示（Verb Grouping）
 * - 同文件 Edit 合并 Diffstat
 * - Agent 结束后立即隐藏，完整记录由操作历史 overlay 展示
 *
 * 数据模型和聚合逻辑见 summary-model.ts
 * Overlay 组件见 summary-overlay.ts
 */

import { truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";
import {
  groupRecords,
  summarizeArgs,
  extractDiffStat,
  extractFilePath,
  type ToolCallRecord,
  type ToolCallStatus,
  type DiffStat,
  type SummaryPanelState,
  type AgentPhase,
} from "./summary-model.js";

// Re-export everything consumers need
export { summarizeArgs } from "./summary-model.js";
export type { ToolCallRecord, ToolCallStatus, DiffStat, SummaryPanelState, AgentPhase } from "./summary-model.js";
export { SummaryOverlayComponent } from "./summary-overlay.js";

// ── 状态指示器图标 ──────────────────────────────────────────────────────────

function statusIcon(status: ToolCallStatus): string {
  switch (status) {
    case "running":
      return currentTheme.fg("textDim", "○");
    case "done":
      return currentTheme.fg("success", "✓");
    case "error":
      return currentTheme.fg("error", "✗");
  }
}

// ── SummaryPanel 组件 ──────────────────────────────────────────────────────

export class SummaryPanelComponent implements Component {
  private state: SummaryPanelState;
  private renderCache: { width: number; lines: string[] } | undefined;
  /** 状态变更回调，通知外部（如 WorkingIndicator）状态已更新 */
  private onChange: (() => void) | undefined;

  constructor(onChange?: () => void) {
    this.state = {
      phase: "idle",
      records: [],
      completedCount: 0,
      modifiedFiles: new Map(),
    };
    this.onChange = onChange;
  }

  /** 重置面板（agent_start 时调用） */
  reset(): void {
    this.state = {
      phase: "idle",
      records: [],
      completedCount: 0,
      modifiedFiles: new Map(),
    };
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** tool 开始执行 */
  startTool(toolName: string, args: Record<string, unknown>): void {
    this.state.phase = "running";
    this.state.records.push({
      toolName,
      args,
      startTime: Date.now(),
      status: "running",
      summary: summarizeArgs(toolName, args),
    });
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** tool 执行结束 */
  endTool(
    toolName: string,
    args: Record<string, unknown>,
    result?: unknown,
    isError?: boolean,
  ): void {
    // 找到最后一个匹配的 running 记录
    const record = this.state.records
      .slice()
      .reverse()
      .find((r) => r.toolName === toolName && r.status === "running");

    if (record) {
      record.status = isError ? "error" : "done";
      record.endTime = Date.now();
      record.diffStat = extractDiffStat(toolName, result);
      record.filePath = extractFilePath(toolName, args, result);

      this.state.completedCount++;

      // 记录文件修改
      if (record.filePath) {
        const existing = this.state.modifiedFiles.get(record.filePath);
        if (existing && record.diffStat) {
          existing.added += record.diffStat.added;
          existing.removed += record.diffStat.removed;
        } else if (record.diffStat) {
          this.state.modifiedFiles.set(record.filePath, { ...record.diffStat });
        } else {
          this.state.modifiedFiles.set(record.filePath, { added: 0, removed: 0 });
        }
      }
    }

    this.renderCache = undefined;
    this.notifyChange();
  }

  /** Agent 结束后隐藏面板；记录仍保留给操作历史 overlay 使用 */
  finishAgent(): void {
    this.state.phase = "done";
    this.renderCache = undefined;
    this.notifyChange();
  }

  /** 获取统一的工具调用记录（用于 overlay 面板） */
  getRecords(): ToolCallRecord[] {
    return this.state.records;
  }

  /** 获取当前完整状态快照 */
  getState(): SummaryPanelState {
    return this.state;
  }

  /** 生成状态行列表，供 WorkingIndicatorComponent 显示子任务摘要 */
  getStatusLines(): string[] {
    const lines: string[] = [];
    const { records, completedCount } = this.state;

    if (completedCount > 0) {
      const grouped = groupRecords(records.filter((r) => r.status !== "running"));
      const recent = grouped.slice(-2);
      for (const gl of recent) {
        const icon = gl.status === "done" ? "✓" : gl.status === "error" ? "✗" : "○";
        let line = `${icon} ${gl.toolName}`;
        if (gl.count > 1) line += ` ×${gl.count}`;
        if (gl.summary) line += ` ${gl.summary}`;
        lines.push(line);
      }
    }

    // 当前进行中的工具
    const running = this.getCurrentRunning();
    if (running) {
      const summary = summarizeArgs(running.toolName, running.args);
      let line = `▶ ${running.toolName}`;
      if (summary) line += ` ${summary}`;
      lines.push(line);
    }

    return lines;
  }

  /** 通知外部状态已变更 */
  private notifyChange(): void {
    this.onChange?.();
  }

  /** 获取当前行中的工具 */
  getCurrentRunning(): ToolCallRecord | undefined {
    return this.state.records.find((r) => r.status === "running");
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const lines: string[] = [];
    const { phase, records, completedCount, modifiedFiles } = this.state;
    const t = currentTheme;

    return []

    // ── idle：不显示任何内容 ──
    if (phase === "idle") {
      return [];
    }

    // ── running：实时更新 ──
    if (phase === "running") {
      const running = this.getCurrentRunning();

      // 第一行：执行状态 + 当前工具
      let header = t.fg("accent", "⚡ 执行中");
      if (completedCount > 0) {
        header += `  ·  ${completedCount} 次操作`;
      }
      if (running) {
        const summary = summarizeArgs(running.toolName, running.args);
        let runningStr = `▶ ${t.boldFg("roleTool", running.toolName)}`;
        if (summary) runningStr += ` ${t.fg("textDim", summary)}`;
        header += `  ·  ${runningStr}`;
      }
      lines.push(truncateToWidth(` ${header}`, safeWidth, "…"));

      // 已完成的分组摘要（最多 3 行）
      if (completedCount > 0) {
        const grouped = groupRecords(records.filter((r) => r.status !== "running"));
        const displayLines = grouped.slice(-3);
        for (const gl of displayLines) {
          let line = `  ${statusIcon(gl.status)} ${t.boldFg("roleTool", gl.toolName)}`;
          if (gl.count > 1) {
            line += `  ×${gl.count}`;
          }
          if (gl.summary) {
            line += `  ${t.fg("textDim", gl.summary)}`;
          }
          lines.push(truncateToWidth(line, safeWidth, "…"));
        }
      }

      this.renderCache = { width: safeWidth, lines };
      return lines;
    }

    // ── done：执行结束后立即隐藏；完整记录由操作历史 overlay 展示 ──
    this.renderCache = { width: safeWidth, lines: [] };
    return lines;
  }
}
