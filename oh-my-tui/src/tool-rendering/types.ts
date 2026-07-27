/**
 * 工具渲染配置类型定义
 */

/** 通用输出模式 */
export type OutputMode = "hidden" | "summary" | "preview";

/** Bash 专用输出模式 */
export type BashOutputMode = "compact" | "summary" | "preview";

/** Diff 布局模式 */
export type DiffViewMode = "auto" | "unified" | "split";

/** 工具所有权配置（决定哪些工具由 oh-my-tui 渲染） */
export interface ToolOwnership {
  read: boolean;
  bash: boolean;
  grep: boolean;
  find: boolean;
  ls: boolean;
  edit: boolean;
  write: boolean;
}

/** 工具渲染完整配置 */
export interface ToolRenderConfig {
  /** 总开关 */
  enabled: boolean;
  /** 工具所有权 */
  ownership: ToolOwnership;
  /** read 工具输出模式 */
  readOutputMode: OutputMode;
  /** grep/find/ls 搜索类工具输出模式 */
  searchOutputMode: OutputMode;
  /** bash 工具输出模式 */
  bashOutputMode: BashOutputMode;
  /** preview 模式最大显示行数 */
  previewLines: number;
  /** bash compact 模式折叠行数 */
  bashCollapsedLines: number;
  /** diff 布局模式 */
  diffViewMode: DiffViewMode;
  /** diff 折叠行数阈值 */
  diffCollapsedLines: number;
  /** split diff 最小宽度 */
  diffSplitMinWidth: number;
}

/** 默认配置 */
export const DEFAULT_TOOL_RENDER_CONFIG: ToolRenderConfig = {
  enabled: true,
  ownership: {
    read: true,
    bash: true,
    grep: true,
    find: true,
    ls: true,
    edit: true,
    write: true,
  },
  readOutputMode: "summary",
  searchOutputMode: "summary",
  bashOutputMode: "compact",
  previewLines: 8,
  bashCollapsedLines: 10,
  diffViewMode: "unified",
  diffCollapsedLines: 24,
  diffSplitMinWidth: 120,
};
