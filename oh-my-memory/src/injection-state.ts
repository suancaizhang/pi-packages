/**
 * 会话内注入状态。
 *
 * 记录：
 *   - 已注入文件绝对路径 → 版本
 *   - 已处理的任务编号集合
 *   - 项目背景是否已注入
 *
 * `session_compact` 时通过 resetForCompact 清空必选上下文相关标记；
 * `/memory:reload` 时通过 clear 全部清空。
 */

export class InjectionState {
  private injected = new Map<string, string>();
  private handledTasks = new Set<string>();
  private projectInjected = false;
  private lastInjectedHandoff?: { absPath: string; version: string };

  /** 检查文件是否已注入且版本相同 */
  isFresh(absPath: string, version: string): boolean {
    return this.injected.get(absPath) === version;
  }

  /** 标记文件为已注入 */
  markInjected(absPath: string, version: string): void {
    this.injected.set(absPath, version);
  }

  /** 已注入文件的路径与版本，用于 status 输出 */
  listInjected(): Array<{ absPath: string; version: string }> {
    return [...this.injected.entries()].map(([absPath, version]) => ({ absPath, version }));
  }

  hasProjectInjected(): boolean {
    return this.projectInjected;
  }

  markProjectInjected(): void {
    this.projectInjected = true;
  }

  isTaskHandled(taskId: string): boolean {
    return this.handledTasks.has(taskId);
  }

  markTaskHandled(taskId: string): void {
    this.handledTasks.add(taskId);
  }

  listHandledTasks(): string[] {
    return [...this.handledTasks];
  }

  markHandoff(absPath: string, version: string): void {
    this.lastInjectedHandoff = { absPath, version };
  }

  lastHandoff(): { absPath: string; version: string } | undefined {
    return this.lastInjectedHandoff;
  }

  /**
   * Compaction 后重置必选上下文标记。
   * 保留已注入文件版本记录（同版本仍不重复注入），
   * 但项目背景和任务编号视为"半新会话"重新处理。
   */
  resetForCompact(): void {
    this.projectInjected = false;
    this.handledTasks.clear();
    this.lastInjectedHandoff = undefined;
  }

  /** 全部清空（reload 用） */
  clear(): void {
    this.injected.clear();
    this.handledTasks.clear();
    this.projectInjected = false;
    this.lastInjectedHandoff = undefined;
  }
}
