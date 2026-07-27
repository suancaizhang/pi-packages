/**
 * HelpPanelComponent — keyboard shortcut reference overlay.
 *
 * Pattern from Kimi Code:
 *   apps/kimi-code/src/tui/components/dialogs/help-panel.ts
 *
 * Rendered as a centered overlay via ctx.ui.custom({ overlay: true }).
 *
 * Usage:
 *   const result = await ctx.ui.custom<void>(
 *     (tui, _theme, _kb, done) => new HelpPanelComponent(done),
 *     { overlay: true, overlayOptions: { width: "60%", maxHeight: "80%" } }
 *   );
 */

import { matchesKey, Key, truncateToWidth, visibleWidth, type Component } from "@earendil-works/pi-tui";
import { currentTheme } from "../../theme/index.js";

export interface HelpEntry {
  key: string;
  description: string;
}

/** 分组标题行（key 为空表示这是标题而非条目） */
interface HelpSection {
  title: string;
  entries: HelpEntry[];
}

const DEFAULT_SECTIONS: HelpSection[] = [
  {
    title: "oh-my-tui",
    entries: [
      { key: "Ctrl+Shift+H", description: "本帮助面板" },
      { key: "Ctrl+Shift+S", description: "展开完整操作历史" },
      { key: "Ctrl+Shift+W", description: "展开欢迎页资源列表" },
      { key: "Ctrl+O", description: "展开折叠的工具输出" },
    ],
  },
  {
    title: "命令",
    entries: [
      { key: "/omt:summary", description: "操作历史 overlay" },
      { key: "/omt:display", description: "工具输出详略 (compact|balanced|verbose)" },
      { key: "/omt:theme", description: "切换 dark / light" },
      { key: "/omt:welcome-expand", description: "欢迎页全部资源" },
      { key: "/omt:clear", description: "清除 widgets" },
    ],
  },
  {
    title: "编辑器",
    entries: [
      { key: "Enter", description: "提交" },
      { key: "Alt+Enter", description: "换行" },
      { key: "↑ / ↓", description: "历史记录" },
      { key: "Tab", description: "文件路径补全" },
      { key: "/", description: "斜杠命令" },
      { key: "Shift+Tab", description: "切换 Plan 模式" },
      { key: "Ctrl+R", description: "搜索历史" },
      { key: "Ctrl+C", description: "取消 / 退出" },
    ],
  },
];


/** 按显示宽度补齐（key 中可能含全宽字符如 ↑ / ↓） */
function padToWidth(text: string, targetWidth: number): string {
  const pad = targetWidth - visibleWidth(text);
  return pad > 0 ? text + " ".repeat(pad) : text;
}

export class HelpPanelComponent implements Component {
  private sections: HelpSection[];
  private onClose: () => void;

  constructor(onClose: () => void, sections = DEFAULT_SECTIONS) {
    this.onClose = onClose;
    this.sections = sections;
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

    // 标题
    const title = currentTheme.boldFg("textStrong", " 快捷键与命令 ");
    lines.push(truncateToWidth(title, safeWidth, "…"));
    lines.push(currentTheme.fg("border", "─".repeat(safeWidth)));

    // 全局统一 key 列宽，让所有分组的描述列对齐
    const allEntries = this.sections.flatMap((s) => s.entries);
    const maxKeyWidth = Math.max(...allEntries.map((e) => visibleWidth(e.key)));

    for (let s = 0; s < this.sections.length; s++) {
      const section = this.sections[s]!;
      if (s > 0) lines.push("");
      lines.push(
        truncateToWidth(" " + currentTheme.boldFg("accent", section.title), safeWidth, "…"),
      );
      for (const entry of section.entries) {
        const keyPart = currentTheme.fg("primary", padToWidth(entry.key, maxKeyWidth));
        const desc = currentTheme.fg("textDim", entry.description);
        lines.push(truncateToWidth("   " + keyPart + "  " + desc, safeWidth, "…"));
      }
    }

    lines.push(currentTheme.fg("border", "─".repeat(safeWidth)));
    lines.push(truncateToWidth(currentTheme.fg("textMuted", " Esc 或 q 关闭"), safeWidth, "…"));

    return lines;
  }
}
