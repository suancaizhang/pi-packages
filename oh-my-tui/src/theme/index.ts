/**
 * Theme system for oh-my-tui.
 *
 * Mirrors the pattern from Kimi Code's theme/theme.ts and theme/colors.ts:
 * a global singleton `currentTheme` whose palette can be swapped at runtime,
 * so all components pick up new colours on the next render frame without
 * needing to be rebuilt.
 *
 * Usage:
 *   import { currentTheme } from "../theme/index.js";
 *   const styled = currentTheme.fg("primary", "hello");
 */

import chalk from "chalk";

// ── Color palette ──────────────────────────────────────────────────────────

export interface ColorPalette {
  /** Brand / interactive colour: links, selected item, focused border */
  primary: string;
  /** Secondary highlight */
  accent: string;

  /** Default body text */
  text: string;
  /** Emphasised / bold text */
  textStrong: string;
  /** Dimmed secondary text: hints, descriptions */
  textDim: string;
  /** Faintest text: counters, scroll info */
  textMuted: string;

  /** Borders */
  border: string;
  /** Focus border */
  borderFocus: string;

  /** Success states */
  success: string;
  /** Warnings */
  warning: string;
  /** Errors */
  error: string;

  /** User message colour */
  roleUser: string;
  /** Tool name / command colour */
  roleTool: string;
  /** System message colour (配置切换、权限提示等非 AI 回复的系统事件) */
  roleSystem: string;
}

export const darkPalette: ColorPalette = {
  primary: "#4FA8FF",
  accent: "#5BC0BE",

  text: "#E0E0E0",
  textStrong: "#F5F5F5",
  textDim: "#B0B0B0",
  textMuted: "#949494",

  border: "#757575",
  borderFocus: "#E8A838",

  success: "#4EC87E",
  warning: "#E8A838",
  error: "#F07171",

  roleUser: "#FFCB6B",
  roleTool: "#BD93F9",
  roleSystem: "#8BE9FD",
};

export const lightPalette: ColorPalette = {
  primary: "#1565C0",
  accent: "#00838F",

  text: "#1A1A1A",
  textStrong: "#1A1A1A",
  textDim: "#454545",
  textMuted: "#5F5F5F",

  border: "#737373",
  borderFocus: "#92660A",

  success: "#0E7A38",
  warning: "#92660A",
  error: "#B91C1C",

  roleUser: "#9A4A00",
  roleTool: "#7C3AED",
  roleSystem: "#0369A1",
};

export type ColorToken = keyof ColorPalette;

// ── Theme class ────────────────────────────────────────────────────────────

export class Theme {
  private _palette: ColorPalette;

  constructor(palette: ColorPalette) {
    this._palette = palette;
  }

  /**
   * 创建一个不可变的快照（用于测试或多实例场景）。
   * 快照不受 setPalette() 影响。
   */
  snapshot(): Theme {
    return new Theme({ ...this._palette });
  }

  get palette(): ColorPalette {
    return this._palette;
  }

  setPalette(palette: ColorPalette): void {
    this._palette = palette;
  }

  color(token: ColorToken): string {
    return this._palette[token];
  }

  fg(token: ColorToken, text: string): string {
    return chalk.hex(this._palette[token])(text);
  }

  boldFg(token: ColorToken, text: string): string {
    return chalk.hex(this._palette[token]).bold(text);
  }



  italicFg(token: ColorToken, text: string): string {
    return chalk.hex(this._palette[token]).italic(text);
  }

  bg(token: ColorToken, text: string): string {
    return chalk.bgHex(this._palette[token])(text);
  }

  bold(text: string): string {
    return chalk.bold(text);
  }

  dim(text: string): string {
    return chalk.dim(text);
  }

  italic(text: string): string {
    return chalk.italic(text);
  }
}

/** Global singleton. Initialise with dark palette; switch via setPalette(). */
export const currentTheme = new Theme(darkPalette);

// ── pi-tui theme adapters ──────────────────────────────────────────────────

import type { MarkdownTheme, EditorTheme } from "@earendil-works/pi-tui";

export function createMarkdownTheme(): MarkdownTheme {
  return {
    heading: (text) => chalk.bold.hex(currentTheme.color("text"))(text),
    link: (text) => chalk.hex(currentTheme.color("primary"))(text),
    linkUrl: (text) => chalk.hex(currentTheme.color("textMuted"))(text),
    code: (text) => chalk.hex(currentTheme.color("primary"))(text),
    codeBlock: (text) => text,
    codeBlockBorder: (text) => chalk.hex(currentTheme.color("textMuted"))(text),
    quote: (text) => chalk.hex(currentTheme.color("textDim"))(text),
    quoteBorder: (text) => chalk.hex(currentTheme.color("textDim"))(text),
    hr: (text) => chalk.hex(currentTheme.color("border"))(text),
    listBullet: (text) => chalk.hex(currentTheme.color("text"))(text.replace(/^-/, "•")),
    bold: (text) => chalk.bold(text),
    italic: (text) => chalk.italic(text),
    strikethrough: (text) => chalk.strikethrough(text),
    underline: (text) => chalk.underline(text),
  };
}

export function createEditorTheme(): EditorTheme {
  return {
    borderColor: (s) => chalk.hex(currentTheme.color("border"))(s),
    selectList: {
      selectedPrefix: (s) => chalk.hex(currentTheme.color("primary"))(s),
      selectedText: (s) => chalk.hex(currentTheme.color("primary"))(s),
      description: (s) => chalk.hex(currentTheme.color("textMuted"))(s),
      scrollInfo: (s) => chalk.hex(currentTheme.color("textMuted"))(s),
      noMatch: (s) => chalk.hex(currentTheme.color("textMuted"))(s),
    },
  };
}
