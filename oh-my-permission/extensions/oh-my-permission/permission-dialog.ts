/**
 * PermissionDialog — 自定义权限确认对话框
 *
 * 使用 TUI 内置组件构建，三种模式：
 *   confirm → P2/P3 双按钮选择（是/否）
 *   select  → P1 三选项列表（允许一次/总是允许/拒绝）
 *   input   → P4 键入命令名确认
 */

import type { Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { DynamicBorder } from "@earendil-works/pi-coding-agent";
import {
  Container, Text, Spacer,
  decodeKittyPrintable, matchesKey, Key, truncateToWidth, visibleWidth,
} from "@earendil-works/pi-tui";
import type { RiskLevel, UserChoice } from "../../src/manager.ts";

/** 模式类型 */
type DialogMode = "confirm" | "select" | "input";

/** 选项标签 */
interface OptionItem {
  label: string;
  value: UserChoice;
}

/** 构造函数参数 */
interface PermissionDialogOptions {
  level: RiskLevel;
  cmdLine: string;
  description?: string;
  mode: DialogMode;
  options?: OptionItem[];
  confirmCommand?: string;
  onDone: (result: UserChoice) => void;
  tui: { requestRender: () => void };
  theme: Theme;
}

/** 风险档位 → 主题前景色 */
function levelFgColor(level: RiskLevel): ThemeColor {
  const map: Record<RiskLevel, ThemeColor> = {
    P0: "success",
    P1: "accent",
    P2: "warning",
    P3: "error",
    P4: "error",
  };
  return map[level];
}

/** 风险档位 → 主题背景色名 */
function levelBgName(level: RiskLevel): string {
  const map: Record<RiskLevel, string> = {
    P0: "toolSuccessBg",
    P1: "selectedBg",
    P2: "toolPendingBg",
    P3: "toolErrorBg",
    P4: "toolErrorBg",
  };
  return map[level];
}

/** 风险档位 Emoji */
const LEVEL_EMOJI: Record<RiskLevel, string> = {
  P0: "✓",
  P1: "ℹ",
  P2: "⚠",
  P3: "⚡",
  P4: "☢",
};

/** 风险档位中文标签 */
const LEVEL_LABEL: Record<RiskLevel, string> = {
  P0: "安全",
  P1: "低风险",
  P2: "中等风险",
  P3: "高风险",
  P4: "极高风险",
};

const MIN_DIALOG_WIDTH = 8;
const HORIZONTAL_PADDING = 2;
const GRAPHEME_SEGMENTER = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function removeLastGrapheme(text: string): string {
  const graphemes = [...GRAPHEME_SEGMENTER.segment(text)].map(({ segment }) => segment);
  graphemes.pop();
  return graphemes.join("");
}

function isPrintableText(text: string): boolean {
  return text.length > 0 && [...text].every((char) => (char.codePointAt(0) ?? 0) >= 32);
}

export class PermissionDialog {
  private level: RiskLevel;
  private cmdLine: string;
  private description?: string;
  private mode: DialogMode;
  private options: OptionItem[];
  private confirmCommand: string;
  private onDone: (result: UserChoice) => void;
  private tui: { requestRender: () => void };
  private theme: Theme;

  // 交互状态
  private selectedIndex = 0;
  private inputBuffer = "";

  // 缓存
  private cachedWidth?: number;
  private cachedLines?: string[];

  constructor(opts: PermissionDialogOptions) {
    this.level = opts.level;
    this.cmdLine = opts.cmdLine;
    this.description = opts.description;
    this.mode = opts.mode;
    this.options = opts.options ?? [];
    this.confirmCommand = opts.confirmCommand ?? "";
    this.onDone = opts.onDone;
    this.tui = opts.tui;
    this.theme = opts.theme;
  }

  handleInput(data: string): void {
    switch (this.mode) {
      case "confirm":
        this.handleConfirmInput(data);
        break;
      case "select":
        this.handleSelectInput(data);
        break;
      case "input":
        this.handleInputInput(data);
        break;
    }
  }

  private handleConfirmInput(data: string): void {
    if (matchesKey(data, Key.left) || matchesKey(data, Key.right) || matchesKey(data, Key.tab)) {
      this.selectedIndex = 1 - this.selectedIndex;
      this.invalidate();
      this.tui.requestRender();
    } else if (matchesKey(data, Key.shift("tab"))) {
      this.selectedIndex = 1 - this.selectedIndex;
      this.invalidate();
      this.tui.requestRender();
    } else if (matchesKey(data, Key.ctrl("y")) || matchesKey(data, "y") || matchesKey(data, Key.shift("y"))) {
      this.onDone("allow-once");
    } else if (matchesKey(data, Key.ctrl("n")) || matchesKey(data, "n") || matchesKey(data, Key.shift("n"))) {
      this.onDone("deny");
    } else if (matchesKey(data, Key.enter)) {
      this.onDone(this.selectedIndex === 0 ? "allow-once" : "deny");
    } else if (matchesKey(data, Key.escape)) {
      this.onDone("deny");
    }
  }

  private handleSelectInput(data: string): void {
    const optionCount = this.options.length;
    if (optionCount === 0) {
      if (matchesKey(data, Key.enter) || matchesKey(data, Key.escape)) this.onDone("deny");
      return;
    }

    const move = (delta: number) => {
      this.selectedIndex = (this.selectedIndex + delta + optionCount) % optionCount;
      this.invalidate();
      this.tui.requestRender();
    };

    if (matchesKey(data, Key.up) || matchesKey(data, "k")) {
      move(-1);
    } else if (matchesKey(data, Key.down) || matchesKey(data, "j") || matchesKey(data, Key.tab)) {
      move(1);
    } else if (matchesKey(data, Key.shift("tab"))) {
      move(-1);
    } else if (matchesKey(data, Key.home)) {
      this.selectedIndex = 0;
      this.invalidate();
      this.tui.requestRender();
    } else if (matchesKey(data, Key.end)) {
      this.selectedIndex = optionCount - 1;
      this.invalidate();
      this.tui.requestRender();
    } else if (matchesKey(data, Key.enter)) {
      this.onDone(this.options[this.selectedIndex]!.value);
    } else if (matchesKey(data, Key.escape)) {
      this.onDone("deny");
    }
  }

  private handleInputInput(data: string): void {
    if (matchesKey(data, Key.enter)) {
      const matched = this.inputBuffer.trim() === this.confirmCommand;
      this.onDone(matched ? "allow-once" : "deny");
    } else if (matchesKey(data, Key.escape)) {
      this.onDone("deny");
    } else if (matchesKey(data, Key.backspace) || matchesKey(data, Key.delete)) {
      if (this.inputBuffer.length > 0) {
        this.inputBuffer = removeLastGrapheme(this.inputBuffer);
        this.invalidate();
        this.tui.requestRender();
      }
    } else {
      const printable = decodeKittyPrintable(data) ?? (isPrintableText(data) ? data : undefined);
      if (printable) {
        this.inputBuffer += printable;
        this.invalidate();
        this.tui.requestRender();
      }
    }
  }

  render(width: number): string[] {
    const safeWidth = Math.max(1, Math.floor(width));
    if (this.cachedLines && this.cachedWidth === safeWidth) {
      return this.cachedLines;
    }

    const t = this.theme;
    const fg = levelFgColor(this.level);
    const headerText = `${LEVEL_EMOJI[this.level]}  -  [${this.level}] ${LEVEL_LABEL[this.level]}`;

    // 极窄终端无法容纳 Text 的左右内边距，改用单行安全裁剪，避免溢出。
    if (safeWidth < MIN_DIALOG_WIDTH) {
      const compactLines = [
        "─".repeat(safeWidth),
        t.fg(fg, t.bold(headerText)),
        t.fg("text", this.cmdLine),
        t.fg("dim", this.getActionHint(safeWidth)),
        "─".repeat(safeWidth),
      ].map((line) => truncateToWidth(line, safeWidth, "…"));
      this.cachedWidth = safeWidth;
      this.cachedLines = compactLines;
      return compactLines;
    }

    const container = new Container();
    container.addChild(new DynamicBorder((s: string) => t.fg(fg, s)));
    container.addChild(new Text(t.fg(fg, t.bold(headerText)), HORIZONTAL_PADDING, 0));

    container.addChild(new Spacer(1));
    const innerW = Math.max(1, safeWidth - HORIZONTAL_PADDING * 2);
    container.addChild(new Text(
      t.fg("text", truncateToWidth(this.cmdLine, innerW, "…")),
      HORIZONTAL_PADDING,
      0,
    ));
    container.addChild(new Spacer(1));

    const sep = "─".repeat(Math.max(1, innerW - HORIZONTAL_PADDING));
    container.addChild(new Text(t.fg("borderMuted", sep), HORIZONTAL_PADDING, 0));

    container.addChild(new Spacer(1));
    if (this.description) {
      const desc = this.level === "P3"
        ? `${this.description}\n${t.fg("error", "⚠ 高风险操作，确认前请再次核对参数。")}`
        : this.description;
      container.addChild(new Text(t.fg("muted", desc), HORIZONTAL_PADDING, 0));
    } else {
      container.addChild(new Text(t.fg("dim", "无额外说明"), HORIZONTAL_PADDING, 0));
    }

    container.addChild(new Spacer(1));
    this.renderActions(container, innerW, t, fg);
    container.addChild(new DynamicBorder((s: string) => t.fg(fg, s)));

    const lines = container.render(safeWidth).map((line) => truncateToWidth(line, safeWidth, "…"));
    this.cachedWidth = safeWidth;
    this.cachedLines = lines;
    return lines;
  }

  private getActionHint(width: number): string {
    const full = this.mode === "select"
      ? "↑ ↓ / j k 移动 · Tab 切换 · Enter 选择 · Esc 拒绝"
      : this.mode === "confirm"
        ? "← → / Tab 切换 · Enter 确认 · Y 允许 · N 拒绝 · Esc 拒绝"
        : "Enter 提交 · Esc 拒绝 · Backspace/Delete 删除";
    const compact = this.mode === "select"
      ? "↑↓/jk · Tab · Enter · Esc"
      : this.mode === "confirm"
        ? "←→ · Tab · Enter · Y 允许 · N 拒绝 · Esc"
        : "Enter · Esc · Backspace/Delete";
    const candidate = visibleWidth(full) <= width ? full : compact;
    return truncateToWidth(candidate, Math.max(1, width), "…");
  }

  private renderActions(
    container: Container, innerW: number, t: Theme, fg: ThemeColor,
  ): void {
    switch (this.mode) {
      case "confirm":
        this.renderConfirmButtons(container, innerW, t, fg);
        break;
      case "select":
        this.renderSelectList(container, innerW, t, fg);
        break;
      case "input":
        this.renderInputField(container, innerW, t, fg);
        break;
    }
  }

  /** P2/P3：双按钮并排 */
  private renderConfirmButtons(
    container: Container, innerW: number, t: Theme, fg: ThemeColor,
  ): void {
    const buttons = [
      { label: "是", value: "allow-once" as UserChoice },
      { label: "否", value: "deny" as UserChoice },
    ];

    const btnLabels = buttons.map((b, i) => {
      const selected = i === this.selectedIndex;
      const sel = selected ? "◉" : "○";
      return selected
        ? t.bg(levelBgName(this.level) as any, t.fg(fg, ` ${sel} ${b.label} `))
        : ` ${t.fg("border", sel)} ${t.fg("muted", b.label)} `;
    });

    const rowStr = truncateToWidth(btnLabels.join("   "), innerW, "…");
    const rowWidth = visibleWidth(rowStr);
    const leftPad = Math.max(0, Math.floor((innerW - rowWidth) / 2));
    container.addChild(new Text(" ".repeat(leftPad) + rowStr, 0, 0));
    container.addChild(new Spacer(1));
    container.addChild(new Text(
      t.fg("dim", this.getActionHint(innerW)),
      HORIZONTAL_PADDING,
      0,
    ));
  }

  /** P1：三选项列表 */
  private renderSelectList(
    container: Container, innerW: number, t: Theme, fg: ThemeColor,
  ): void {
    const maxLabelWidth = Math.max(1, innerW - HORIZONTAL_PADDING);
    this.options.forEach((opt, i) => {
      const selected = i === this.selectedIndex;
      const prefix = selected ? t.fg(fg, "◉") : t.fg("border", "○");
      const label = truncateToWidth(opt.label, maxLabelWidth - 2, "…");
      container.addChild(new Text(
        `${prefix} ${selected ? t.fg("text", label) : t.fg("muted", label)}`,
        HORIZONTAL_PADDING,
        0,
      ));
    });

    container.addChild(new Spacer(1));
    container.addChild(new Text(
      t.fg("dim", this.getActionHint(innerW)),
      HORIZONTAL_PADDING,
      0,
    ));
  }

  /** P4：输入确认 */
  private renderInputField(
    container: Container, innerW: number, t: Theme, _fg: ThemeColor,
  ): void {
    const prompt = `键入 "${this.confirmCommand}" 以确认，其他内容将拒绝`;
    container.addChild(new Text(
      t.fg("warning", truncateToWidth(prompt, innerW, "…")),
      HORIZONTAL_PADDING,
      0,
    ));

    container.addChild(new Spacer(1));
    const fieldWidth = Math.max(1, innerW - HORIZONTAL_PADDING);
    const inputLine = truncateToWidth(
      `> ${this.inputBuffer}${t.fg("accent", "▌")}`,
      fieldWidth,
      "",
      true,
    );
    const inputBg = t.bg("toolPendingBg", ` ${inputLine} `);
    container.addChild(new Text(inputBg, HORIZONTAL_PADDING, 0));

    container.addChild(new Spacer(1));
    container.addChild(new Text(
      t.fg("dim", this.getActionHint(innerW)),
      HORIZONTAL_PADDING,
      0,
    ));
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }
}