/**
 * WelcomeComponent — Kimi Code 风格的启动欢迎横幅。
 *
 * 显示无边框的欢迎面板：
 *   ╭────────╮  Welcome to oh-my-tui!
 *   │  ◕～◕､ │  Send / for commands
 *   ╰────────╯
 *
 *   Directory: /mnt/d/workspace
 *   Model:     claude-sonnet-4.6
 *   Version:   0.1.0
 *
 *   Skills:
 *     • skill1
 *     • skill2
 *
 *   Extensions:
 *     • ext1
 *
 *   Context:
 *     • AGENTS.md
 *
 * 通过 ctx.ui.setHeader() 注入。
 */

import { truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import chalk from "chalk";

import { currentTheme } from "../../theme/index.js";

const LOGO = ["   ◕～◕､  "] as const;
const LOGO_WIDTH = Math.max(...LOGO.map((r) => visibleWidth(r)));

/**
 * 按显示宽度右侧补齐（而非 String.padEnd 的 UTF-16 code unit 计数）。
 * logo 中含全宽字符（如 ～ U+FF5E），padEnd 会补多空格导致右框线错位。
 */
function padToWidth(text: string, targetWidth: number): string {
  const pad = targetWidth - visibleWidth(text);
  return pad > 0 ? text + " ".repeat(pad) : text;
}
const GAP = "  ";
const MARGIN = "  ";
const MARGIN_WIDTH = 2;
// const VERSION = "0.1.0";

/** 资源列表展开时最多直接显示条目数，超过则显示 "… and N more" */
const MAX_VISIBLE_ITEMS = 3;

export interface WelcomeOptions {
  model: string;
  cwd: string;
  skills?: string[];
  extensions?: string[];
  contextFiles?: string[];
}

export class WelcomeComponent implements Component {
  private opts: WelcomeOptions;

  constructor(opts: WelcomeOptions) {
    this.opts = opts;
  }

  setModel(model: string): void {
    this.opts.model = model;
  }

  setCwd(cwd: string): void {
    this.opts.cwd = cwd;
  }

  setSkills(skills: string[]): void {
    this.opts.skills = skills;
  }

  setExtensions(extensions: string[]): void {
    this.opts.extensions = extensions;
  }

  setContextFiles(files: string[]): void {
    this.opts.contextFiles = files;
  }

  invalidate(): void {}

  render(width: number): string[] {
    const colors = currentTheme.palette;
    const safeWidth = Math.max(0, width);
    const primary = (s: string) => chalk.hex(colors.primary)(s);
    // 欢迎页信息区使用浅灰色，logo 与标题仍使用品牌蓝。
    const infoColor = (s: string) => chalk.hex(colors.textDim)(s);
    const label = (s: string) => chalk.bold.hex(colors.textDim)(s);

    if (safeWidth < 24) {
      return [
        "",
        primary("Welcome to oh-my-tui!"),
        infoColor("Send / for commands"),
        infoColor(`Model: ${this.opts.model || "not set"}`),
        "",
      ].map((l) => truncateToWidth(l, safeWidth, "…"));
    }

    const innerWidth = safeWidth;
    const textWidth = Math.max(4, innerWidth - MARGIN_WIDTH - LOGO_WIDTH - GAP.length);

    // Logo + title rows
    const row0 = truncateToWidth(
      chalk.bold.hex(colors.primary)("Welcome to oh-my-tui!"),
      textWidth,
      "…",
    );
    const row1 = truncateToWidth(
      infoColor("Send / for commands · Ctrl+Shift+H for help"),
      textWidth,
      "…",
    );

    const logoLines = LOGO.map((line, i) => {
      const text = i === 0 ? row0 : i === 1 ? row1 : "";
      return primary(padToWidth(line, LOGO_WIDTH)) + GAP + text;
    });

    // Info rows
    const infoLines = [
      label("Directory: ") + infoColor(this.opts.cwd),
      label("Model:     ") + infoColor(this.opts.model || "not set"),
      // label("Version:   ") + VERSION,
    ];

    // 资源列表：截断显示，超过 MAX_VISIBLE_ITEMS 则显示 "… and N more"
    const resourceLines: string[] = [];

    if (this.opts.skills && this.opts.skills.length > 0) {
      resourceLines.push("", label("Skills:"));
      const items = this.opts.skills;
      const shown = items.slice(0, MAX_VISIBLE_ITEMS);
      for (const s of shown) {
        resourceLines.push(infoColor(`  • ${s}`));
      }
      if (items.length > MAX_VISIBLE_ITEMS) {
        resourceLines.push(infoColor(`  … and ${items.length - MAX_VISIBLE_ITEMS} more · /omt:welcome-expand 展开`));
      }
    }

    if (this.opts.extensions && this.opts.extensions.length > 0) {
      resourceLines.push("", label("Extensions:"));
      const items = this.opts.extensions;
      const shown = items.slice(0, MAX_VISIBLE_ITEMS);
      for (const e of shown) {
        resourceLines.push(infoColor(`  • ${e}`));
      }
      if (items.length > MAX_VISIBLE_ITEMS) {
        resourceLines.push(infoColor(`  … and ${items.length - MAX_VISIBLE_ITEMS} more · /omt:welcome-expand 展开`));
      }
    }

    if (this.opts.contextFiles && this.opts.contextFiles.length > 0) {
      resourceLines.push("", label("Context:"));
      const items = this.opts.contextFiles;
      const shown = items.slice(0, MAX_VISIBLE_ITEMS);
      for (const f of shown) {
        resourceLines.push(infoColor(`  • ${f}`));
      }
      if (items.length > MAX_VISIBLE_ITEMS) {
        resourceLines.push(infoColor(`  … and ${items.length - MAX_VISIBLE_ITEMS} more · /omt:welcome-expand 展开`));
      }
    }

    const contentLines: string[] = [...logoLines, "", ...infoLines, ...resourceLines];

    const lines: string[] = [""];

    for (const content of contentLines) {
      const truncated = truncateToWidth(content, innerWidth - MARGIN_WIDTH, "…");
      lines.push(MARGIN + truncated);
    }

    lines.push("");

    return lines;
  }
}