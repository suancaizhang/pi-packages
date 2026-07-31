/**
 * handoff 目标路径构造：
 *   sessions/<项目名>/handoff_YYYYMMDD_HHmm_<slug>.md
 * 重名时追加 -2、-3、… 后缀。
 */

import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/** 时间戳格式化：YYYYMMDD_HHmm（本地时区） */
export function formatTimestamp(d: Date = new Date()): string {
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    d.getFullYear().toString() +
    pad(d.getMonth() + 1) +
    pad(d.getDate()) +
    "_" +
    pad(d.getHours()) +
    pad(d.getMinutes())
  );
}

/**
 * 把用户输入 slug 化：
 *   - 小写
 *   - 保留 ASCII 字母/数字/CJK 字符，其他替换为 -
 *   - 折叠连续的 -
 *   - 首尾去除 -
 *   - 限长 40 字符
 */
export function slugify(input: string, fallback = "session"): string {
  if (!input || !input.trim()) return fallback;
  let s = input.toLowerCase();
  // 允许 ASCII 字母数字与 CJK
  s = s.replace(/[^a-z0-9\u4e00-\u9fff\u3400-\u4dbf]+/g, "-");
  s = s.replace(/-{2,}/g, "-");
  s = s.replace(/^-+|-+$/g, "");
  if (!s) return fallback;
  return s.slice(0, 40);
}

export interface BuildHandoffPathOptions {
  /** 逻辑 sessions 目录（config.directories.sessions） */
  sessionsDir: string;
  projectName: string;
  slug: string;
  /** 生成时间，注入方便测试 */
  now?: Date;
  /** 目标知识库根，用于检查重名 */
  root: string;
}

/**
 * 返回逻辑相对路径（用于候选 target 字段）和绝对路径。
 * 若首选路径已存在，追加 -2、-3… 直到不冲突。
 */
export function buildHandoffPath(opts: BuildHandoffPathOptions): {
  relPath: string;
  absPath: string;
} {
  const ts = formatTimestamp(opts.now);
  const base = `handoff_${ts}_${opts.slug}`;
  let attempt = 1;
  while (true) {
    const name = attempt === 1 ? `${base}.md` : `${base}-${attempt}.md`;
    const relPath = `${opts.sessionsDir}/${opts.projectName}/${name}`;
    const absPath = resolve(opts.root, relPath);
    if (!absPath.startsWith(opts.root + "/") && absPath !== opts.root) {
      // 越界保护
      throw new Error(`handoff 目标越界: ${absPath}`);
    }
    if (!existsSync(absPath)) {
      return { relPath, absPath };
    }
    attempt += 1;
    if (attempt > 999) throw new Error("handoff 重名尝试超过 999 次");
  }
}

/** 内部工具 */
export function _joinForTest(root: string, rel: string): string {
  return join(root, rel);
}
