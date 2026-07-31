/**
 * TodoStateManager — Todo 列表内存状态管理
 *
 * 职责：
 * - 读写 todo 列表
 * - 校验输入合法性
 * - 全部完成后延迟自动清除
 * - 从 session branch 重建状态（支持 /reload、/fork、/tree）
 *
 * 参考 pi-archimedes/todo 的 state-manager，去除 bus 依赖。
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TodoItem, TodoStats, ValidationResult } from "./types.js";

/** 自动清除延迟（毫秒） */
const AUTO_CLEAR_DELAY_MS = 2000;

export class TodoStateManager {
  private todos: TodoItem[] = [];
  private autoClearTimer: ReturnType<typeof setTimeout> | undefined;

  /** 读取当前列表（返回副本） */
  read(): TodoItem[] {
    return [...this.todos];
  }

  /** 整体替换列表；全部完成时触发自动清除 */
  write(todos: TodoItem[]): void {
    this.cancelAutoClear();
    this.todos = todos.map((t) => ({ ...t }));

    if (todos.length > 0 && todos.every((t) => t.status === "completed")) {
      this.scheduleAutoClear(() => this.clear());
    }
  }

  /** 清空列表 */
  clear(): void {
    this.cancelAutoClear();
    this.todos = [];
  }

  /** 统计信息 */
  getStats(): TodoStats {
    const total = this.todos.length;
    const completed = this.todos.filter((t) => t.status === "completed").length;
    const inProgress = this.todos.filter((t) => t.status === "in-progress").length;
    const notStarted = this.todos.filter((t) => t.status === "not-started").length;
    return { total, completed, inProgress, notStarted };
  }

  /** 校验 todo 数组合法性 */
  validate(todos: TodoItem[]): ValidationResult {
    const errors: string[] = [];

    if (!Array.isArray(todos)) {
      return { valid: false, errors: ["todoList 必须是数组"] };
    }

    const validStatuses = new Set(["not-started", "in-progress", "completed"]);

    for (let i = 0; i < todos.length; i++) {
      const item = todos[i];
      const prefix = `第 ${i + 1} 项`;

      if (!item) {
        errors.push(`${prefix}: 条目为 undefined`);
        continue;
      }
      if (item.id == null || typeof item.id !== "number") {
        errors.push(`${prefix}: 缺少有效的 'id'（数字）`);
      }
      if (!item.title || typeof item.title !== "string") {
        errors.push(`${prefix}: 缺少有效的 'title'`);
      }
      if (!item.description || typeof item.description !== "string") {
        errors.push(`${prefix}: 缺少有效的 'description'`);
      }
      if (!item.status || !validStatuses.has(item.status)) {
        errors.push(`${prefix}: 'status' 必须是 not-started / in-progress / completed`);
      }
    }

    return { valid: errors.length === 0, errors };
  }

  /**
   * 从 session branch 重建状态。
   * 扫描 manage_todo_list 的 toolResult，取最后一次写入的 todos。
   */
  loadFromSession(ctx: ExtensionContext): void {
    this.todos = [];

    for (const entry of ctx.sessionManager.getBranch()) {
      if (entry.type !== "message") continue;
      const msg = entry.message;
      if (msg.role !== "toolResult" || msg.toolName !== "manage_todo_list") continue;

      const details = msg.details as { todos?: TodoItem[] } | undefined;
      if (details?.todos) {
        this.todos = details.todos.map((t) => ({ ...t }));
      }
    }
  }

  /** 调度自动清除 */
  scheduleAutoClear(callback: () => void): void {
    this.cancelAutoClear();
    this.autoClearTimer = setTimeout(() => {
      this.autoClearTimer = undefined;
      callback();
    }, AUTO_CLEAR_DELAY_MS);
  }

  /** 取消自动清除 */
  cancelAutoClear(): void {
    if (this.autoClearTimer) {
      clearTimeout(this.autoClearTimer);
      this.autoClearTimer = undefined;
    }
  }
}
