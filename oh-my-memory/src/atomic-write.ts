/**
 * 原子写入：同目录临时文件 + rename。
 *
 * 命名：.<basename>.<随机6位>.tmp
 * 失败时 try/finally 删除临时文件。
 */

import { mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";

/**
 * 原子写入指定绝对路径。
 * 目标目录不存在时自动创建（递归）。
 */
export function atomicWrite(absPath: string, content: string): void {
  const dir = dirname(absPath);
  mkdirSync(dir, { recursive: true });
  const tmp = join(
    dir,
    `.${basename(absPath)}.${randomBytes(3).toString("hex")}.tmp`,
  );
  try {
    writeFileSync(tmp, content, "utf-8");
    renameSync(tmp, absPath);
  } catch (err) {
    // 清理临时文件
    try { unlinkSync(tmp); } catch {}
    throw err;
  }
}
