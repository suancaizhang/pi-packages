/**
 * WelcomeExpandOverlay — 展开欢迎页截断的资源列表（技能/扩展/上下文）
 *
 * 以 centered overlay 方式展示完整列表，支持 ↑↓/PgUp/PgDn 滚动、Esc/q 关闭。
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
  /** 当前滚动偏移（行数），上界在 render 时按内容长度收口 */
  private scrollOffset = 0;

  constructor(onClose: () => void, opts: WelcomeExpandOptions) {
    this.onClose = onClose;
    this.opts = opts;
  }

  handleInput(data: string): void {
    if (matchesKey(data, Key.escape) || matchesKey(data, "q")) {
      this.onClose();
      return;
    }
    // 滚动键：handleInput 返回后 TUI 会自动 requestRender()
    const page = Math.max(1, this.estimateViewport() - 2);
    if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
      this.scrollOffset = Math.max(0, this.scrollOffset - 1);
    } else if (matchesKey(data, Key.down) || matchesKey(data, "j")) {
      this.scrollOffset += 1;
    } else if (matchesKey(data, Key.pageUp)) {
      this.scrollOffset = Math.max(0, this.scrollOffset - page);
    } else if (matchesKey(data, Key.pageDown)) {
      this.scrollOffset += page;
    } else if (matchesKey(data, Key.home)) {
      this.scrollOffset = 0;
    } else if (matchesKey(data, Key.end)) {
      this.scrollOffset = Number.MAX_SAFE_INTEGER; // render 时收口到底部
    }
  }

  invalidate(): void {}

  render(width: number): string[] {
    const safeWidth = Math.max(1, width);
    const content = this.buildContent(safeWidth);

    // 内容装得下就无需滚动
    const viewport = this.estimateViewport();
    const maxOffset = Math.max(0, content.length - viewport);
    if (maxOffset === 0) {
      this.scrollOffset = 0;
      return content;
    }

    // viewport 最后一行留给滚动状态栏
    this.scrollOffset = Math.max(0, Math.min(this.scrollOffset, maxOffset));
    const bodyRows = viewport - 1;
    const window = content.slice(this.scrollOffset, this.scrollOffset + bodyRows);

    const from = this.scrollOffset + 1;
    const to = Math.min(this.scrollOffset + bodyRows, content.length);
    const upHint = this.scrollOffset > 0 ? "↑" : "·";
    const downHint = this.scrollOffset < maxOffset ? "↓" : "·";
    window.push(
      currentTheme.fg(
        "textMuted",
        ` ${upHint} ${from}-${to}/${content.length} ${downHint}   ↑↓/PgUp/PgDn 滚动 · Esc 关闭 `,
      ),
    );
    return window;
  }

  /**
   * 估算 overlay 可见高度（行数）。
   *
   * Component.render(width) 接口不传高度，只能估算：注册处
   * overlayOptions.maxHeight = "80%"（见 register-commands.ts），pi-tui 的
   * parseSizeValue 采用 Math.floor(termHeight * 80 / 100)，此处复刻保持一致。
   */
  private estimateViewport(): number {
    const termRows = process.stdout.rows || 24;
    return Math.max(2, Math.floor((termRows * 80) / 100));
  }

  /** 构建完整内容行（每行已截断到宽度） */
  private buildContent(safeWidth: number): string[] {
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