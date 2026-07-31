/**
 * 临时文件生命周期管理
 *
 * 文件名格式：pi-omp-<timestamp>-<uuid>.<ext>
 * - timestamp 便于启动清理时判断 age
 * - uuid 保证唯一
 * - ext 从 mime 推导，模型看到路径能推测格式
 *
 * 三种销毁时机：
 *   1. 提交后不删 —— 会话内可反复引用
 *   2. session_shutdown 时 unlink 本 session 生成的所有文件
 *   3. session_start 时清理 tmpdir 里 > STALE_AGE_MS 的旧文件（自愈崩溃残留）
 */

import { randomUUID } from "node:crypto";
import { readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** 文件前缀 —— 用于 glob 匹配和清理 */
const FILE_PREFIX = "pi-omp-";

/** 24 小时前的文件视为「旧」，启动时清理 */
const STALE_AGE_MS = 24 * 60 * 60 * 1000;

/** MIME → 扩展名。未知 mime 一律 .png（我们 PowerShell 通道只产出 PNG） */
const EXT_BY_MIME: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/bmp": "bmp",
};

/** 写入临时文件，返回绝对路径 */
export function writeTempImage(bytes: Uint8Array, mimeType: string): string {
  const ext = EXT_BY_MIME[mimeType.toLowerCase()] ?? "png";
  const filename = `${FILE_PREFIX}${Date.now()}-${randomUUID()}.${ext}`;
  const filePath = join(tmpdir(), filename);
  writeFileSync(filePath, bytes);
  return filePath;
}

/** 静默删除文件 —— 不存在或无权限时不抛错 */
export function unlinkTempImage(filePath: string): void {
  try {
    unlinkSync(filePath);
  } catch {
    /* silent */
  }
}

/**
 * 清理 tmpdir 里超过 STALE_AGE_MS 的旧 pi-omp-* 文件。
 * 用于会话启动时自愈残留（上次崩溃 / 强杀留下的）。
 * 返回删除数量，便于调试。
 */
export function cleanupStaleFiles(now: number = Date.now()): number {
  let removed = 0;
  const dir = tmpdir();
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of entries) {
    if (!name.startsWith(FILE_PREFIX)) continue;
    const filePath = join(dir, name);
    try {
      const stat = statSync(filePath);
      if (now - stat.mtimeMs > STALE_AGE_MS) {
        unlinkSync(filePath);
        removed += 1;
      }
    } catch {
      /* silent */
    }
  }
  return removed;
}
