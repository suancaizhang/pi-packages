/**
 * oh-my-lsp — LSP 上下文块格式化
 *
 * 实现 ADR-0010：
 *   - 格式：代码块 + 一行位置/用途注释
 *   - 如 `// src/foo.ts:12 - definition of foo`
 *   - 与 Hashline SEARCH/REPLACE 保持同一哲学：代码即上下文
 *   - LSP 不可用时直接返回空串（零模板改动，ADR-0010）
 */

import { relative } from "node:path";
import type { LspContextResult, LspContextBlock } from "./types.ts";

/**
 * 将 LSP 三件套结果格式化为 prompt 注入块
 * 降级时返回空字符串（ADR-0010：降级路径零模板改动）
 */
export function formatLspContext(
  result: LspContextResult,
  cwd: string,
): string {
  if (result.degraded && result.definitions.length === 0 && result.references.length === 0 && !result.hover) {
    return ""; // 完全降级，不附加任何内容
  }

  const blocks: LspContextBlock[] = [];

  // hover 签名（最简洁，放最前）
  if (result.hover) {
    blocks.push({
      comment: `// ${relPath(result.filePath, cwd)}:${result.position.line + 1} - type signature`,
      code: result.hover.signature + (result.hover.documentation ? `\n// ${result.hover.documentation}` : ""),
    });
  }

  // 跳转定义
  for (const def of result.definitions) {
    const loc = `${relPath(def.filePath, cwd)}:${def.range.start.line + 1}`;
    blocks.push({
      comment: `// ${loc} - definition`,
      code: def.snippet,
    });
  }

  // 使用现场
  for (const ref of result.references) {
    const loc = `${relPath(ref.filePath, cwd)}:${ref.range.start.line + 1}`;
    blocks.push({
      comment: `// ${loc} - usage`,
      code: ref.snippet,
    });
  }

  if (blocks.length === 0) return "";

  return blocks.map(b => `${b.comment}\n\`\`\`\n${b.code}\n\`\`\``).join("\n\n");
}

/**
 * 生成 LSP 上下文注入的 prompt 前缀（用于 system prompt）
 */
export function buildLspPromptPrefix(lspContext: string): string {
  if (!lspContext) return "";
  return `## LSP 上下文（生成前查询）\n\n${lspContext}\n\n`;
}

function relPath(filePath: string, cwd: string): string {
  try {
    const rel = relative(cwd, filePath);
    return rel.startsWith("..") ? filePath : rel;
  } catch {
    return filePath;
  }
}
