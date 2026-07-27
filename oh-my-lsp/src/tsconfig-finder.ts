/**
 * oh-my-lsp — tsconfig 查找工具
 *
 * 从文件路径向上查找最近的 tsconfig.json
 * 纯 JS workspace（无 tsconfig）不进 LRU 池（ADR-0016）
 */

import { existsSync } from "node:fs";
import { dirname, join, parse } from "node:path";

/**
 * 从文件路径向上查找最近的 tsconfig.json
 * 找不到时返回 undefined（纯 JS workspace，ADR-0016）
 */
export function findTsconfig(filePath: string): string | undefined {
  let dir = dirname(filePath);
  const { root } = parse(filePath);

  while (true) {
    const candidate = join(dir, "tsconfig.json");
    if (existsSync(candidate)) return candidate;

    // 也检查 tsconfig.base.json / tsconfig.app.json 等变体
    for (const variant of ["tsconfig.base.json", "tsconfig.app.json", "tsconfig.node.json"]) {
      const v = join(dir, variant);
      if (existsSync(v)) return v;
    }

    const parent = dirname(dir);
    if (parent === dir || dir === root) break;
    dir = parent;
  }

  return undefined;
}

/**
 * 判断文件是否是 TS/JS 文件（可以使用 tsserver）
 */
export function isTsJsFile(filePath: string): boolean {
  return /\.(ts|tsx|js|jsx|mts|cts|mjs|cjs)$/.test(filePath);
}

/**
 * 判断是否是纯 .d.ts 声明文件（不需要 tsserver，ADR-0011）
 */
export function isDtsOnlyFile(filePath: string): boolean {
  return filePath.endsWith(".d.ts") || filePath.endsWith(".d.mts") || filePath.endsWith(".d.cts");
}
