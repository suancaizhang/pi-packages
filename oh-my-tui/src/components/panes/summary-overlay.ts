/**
 * SummaryOverlay — 完整操作历史 overlay 组件
 *
 * 从 summary-panel.ts 中拆出。
 */

import { matchesKey, Key, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme, type Theme } from "../../theme/index.js";
import {
  groupRecords,
  type ToolCallRecord,
  type ToolCallStatus,
} from "./summary-model.js";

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

// ── Overlay 组件 ────────────────────────────────────────────────────────────

export class SummaryOverlayComponent implements Component {
  private records: ToolCallRecord[];
  private renderCache: { width: number; lines: string[] } | undefined;
  private onClose: (() => void) | undefined;
  private theme: Theme;

  constructor(records: ToolCallRecord[], onClose?: () => void, theme?: Theme) {
    this.records = records;
    this.onClose = onClose;
    this.theme = theme ?? currentTheme;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
      this.onClose?.();
    }
  }

  setRecords(records: ToolCallRecord[]): void {
    this.records = records;
    this.renderCache = undefined;
  }

  invalidate(): void {
    this.renderCache = undefined;
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    if (this.renderCache?.width === safeWidth) {
      return this.renderCache.lines;
    }

    const t = this.theme;
    const lines: string[] = [];

    // 标题
    const title = t.boldFg("primary", " 操作历史 ");
    const titleWidth = visibleWidth(title);
    const sep = t.fg("border", "─".repeat(Math.min(safeWidth - titleWidth, 60)));
    lines.push(` ${title}${sep}`);
    lines.push("");

    if (this.records.length === 0) {
      lines.push(` ${t.fg("textDim", "暂无操作记录")}`);
      this.renderCache = { width: safeWidth, lines };
      return lines;
    }

    // 按分组显示
    const grouped = groupRecords(this.records);

    for (const gl of grouped) {
      const icon = statusIcon(gl.status);
      const name = t.boldFg("roleTool", gl.toolName);
      const count = gl.count > 1 ? ` ×${gl.count}` : "";
      const summary = gl.summary ? ` ${t.fg("textDim", gl.summary)}` : "";

      const line = ` ${icon} ${name}${count}${summary}`;
      lines.push(truncateToWidth(line, safeWidth, "…"));
    }

    // 底部统计
    lines.push("");
    const doneCount = this.records.filter((r) => r.status === "done").length;
    const errorCount = this.records.filter((r) => r.status === "error").length;
    const totalCount = this.records.length;

    let stats = t.fg("textDim", ` 总计 ${totalCount} 次操作`);
    if (doneCount > 0) stats += ` · ${t.fg("success", `${doneCount} 成功`)}`;
    if (errorCount > 0) stats += ` · ${t.fg("error", `${errorCount} 失败`)}`;
    lines.push(stats);

    // 按键提示
    lines.push("");
    lines.push(` ${t.fg("textMuted", "按 Esc 关闭")}`);

    this.renderCache = { width: safeWidth, lines };
    return lines;
  }
}
