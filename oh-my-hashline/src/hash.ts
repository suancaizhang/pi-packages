/**
 * oh-my-hashline — hash 工具
 *
 * 使用 Node.js 内建 crypto 模块计算稳定 hash
 * 格式：SHA-256 前 16 字节 hex（32 字符）
 */

import { createHash } from "node:crypto";

/**
 * 计算内容 hash（SHA-256 前 16 字节 hex）
 */
export function hashContent(content: string): string {
  return createHash("sha256")
    .update(content, "utf-8")
    .digest("hex")
    .slice(0, 32);
}

/**
 * 计算整文件 hash（同上，语义区分）
 */
export function hashFile(content: string): string {
  return hashContent(content);
}
