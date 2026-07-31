/**
 * Todo 任务追踪 — 类型定义
 *
 * 参考 pi-archimedes/todo 的数据模型，适配 oh-my-tui 主题体系。
 */

/** 单个 todo 的状态 */
export type TodoStatus = "not-started" | "in-progress" | "completed";

/** 单个 todo 条目 */
export interface TodoItem {
  /** 从 1 开始的顺序 ID */
  id: number;
  /** 简洁的动作导向标签（3-7 词），显示在 UI 中 */
  title: string;
  /** 详细上下文、需求或实现备注 */
  description: string;
  /** 当前状态 */
  status: TodoStatus;
}

/** 存储在 tool result details 中，用于 session 持久化 */
export interface TodoDetails {
  operation: "read" | "write";
  todos: TodoItem[];
  error?: string;
}

/** Todo 列表统计 */
export interface TodoStats {
  total: number;
  completed: number;
  inProgress: number;
  notStarted: number;
}

/** 校验结果 */
export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/** 各状态的图标 */
export const STATUS_ICONS: Record<TodoStatus, string> = {
  completed: "✓",
  "in-progress": "◉",
  "not-started": "○",
};
