/**
 * WelcomeExpandOverlay — 展开欢迎页截断的资源列表（技能/扩展/上下文）
 *
 * 以 centered overlay 方式展示完整列表，支持键盘导航和 Esc 关闭。
 *
 * 用法：
 *   const result = await ctx.ui.custom<void>(
 *     (_tui, _theme, _kb, done) => new WelcomeExpandOverlay(done, opts),
 *     { overlay: true, overlayOptions: { width: "55%", maxHeight: "80%", anchor: "center" } }
 *   );
 */

import { matchesKey, Key, truncateToWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";

export interface WelcomeExpandOptions {
  skills: string[];
  extensions: string[];
  contextFiles: string[];
}

export class WelcomeExpandOverlay implements Component {
  private onClose: () => void;
  private opts: WelcomeExpandOptions;

  constructor(onClose: () => void, opts: WelcomeExpandOptions) {
    this.onClose = onClose;
    this.opts = opts;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
      this.onClose();
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    const lines: string[] = [];

    // ── 标题 ──
    lines.push(currentTheme.boldFg("text", " Welcome  — 完整资源列表 "));
    lines.push(currentTheme.fg("border", "─".repeat(safeWidth)));

    // ── 技能 ──
    if (this.opts.skills.length > 0) {
      lines.push("");
      lines.push(currentTheme.fg("text", currentTheme.bold("Skills:")));
      for (const s of this.opts.skills) {
        lines.push(currentTheme.fg("textDim", `  • ${s}`));
      }
    }

    // ── 扩展 ──
    if (this.opts.extensions.length > 0) {
      lines.push("");
      lines.push(currentTheme.fg("text", currentTheme.bold("Extensions:")));
      for (const e of this.opts.extensions) {
        lines.push(currentTheme.fg("textDim", `  • ${e}`));
      }
    }

    // ── 上下文文件 ──
    if (this.opts.contextFiles.length > 0) {
      lines.push("");
      lines.push(currentTheme.fg("text", currentTheme.bold("Context:")));
      for (const f of this.opts.contextFiles) {
        lines.push(currentTheme.fg("textDim", `  • ${f}`));
      }
    }

    // ── 底部提示 ──
    lines.push("");
    lines.push(currentTheme.fg("border", "─".repeat(safeWidth)));
    lines.push(currentTheme.fg("textMuted", " Press Esc or q to close"));

    // 截断每行
    return lines.map((l) => truncateToWidth(l, safeWidth, "…"));
  }
}