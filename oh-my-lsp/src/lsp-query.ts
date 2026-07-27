/**
 * oh-my-lsp — LSP 三件套查询
 *
 * 实现 ADR-0009：LSP 只在补丁生成前作为上下文增强
 * 实现 ADR-0010：
 *   - 三件套：跳转定义 + 查找引用 + hover 签名
 *   - 使用现场上限 N=5，同文件优先
 *   - 每个使用现场上下各 3 行上下文
 *   - LSP 失败静默降级，不占 K=3 重试预算
 */

import { readFileSync, existsSync } from "node:fs";
import type { TsserverProcess } from "./tsserver-pool.ts";
import type {
  LspPosition,
  LspContextResult,
  LspDefinition,
  LspReference,
  LspHover,
} from "./types.ts";

/** 使用现场最大数量（ADR-0010） */
const MAX_REFERENCES = 5;

/** 使用现场上下文行数（ADR-0010） */
const CONTEXT_LINES = 3;

/**
 * 执行 LSP 三件套查询
 * 任何一步失败均静默降级（ADR-0010）
 */
export async function queryLspTriple(
  pool: import("./tsserver-pool.ts").TsserverPool,
  proc: TsserverProcess,
  filePath: string,
  position: LspPosition,
  generationCycleId: string,
): Promise<LspContextResult> {
  // 确保文件已在 tsserver 中打开
  try {
    await pool.sendRequest(proc, "open", {
      file: filePath,
    });
  } catch {
    // 忽略，可能已经打开
  }

  const results = await Promise.allSettled([
    queryDefinition(pool, proc, filePath, position),
    queryReferences(pool, proc, filePath, position, generationCycleId),
    queryHover(pool, proc, filePath, position),
  ]);

  const definitions = results[0]?.status === "fulfilled" ? results[0].value : [];
  const references = results[1]?.status === "fulfilled" ? results[1].value : [];
  const hover = results[2]?.status === "fulfilled" ? results[2].value : undefined;

  const degraded = results.some(r => r.status === "rejected");
  const degradeReason = degraded
    ? results
        .filter(r => r.status === "rejected")
        .map(r => (r as PromiseRejectedResult).reason?.message ?? "unknown")
        .join("; ")
    : undefined;

  return {
    filePath,
    position,
    definitions,
    references,
    hover,
    degraded,
    degradeReason,
  };
}

/**
 * 跳转定义
 */
async function queryDefinition(
  pool: import("./tsserver-pool.ts").TsserverPool,
  proc: TsserverProcess,
  filePath: string,
  position: LspPosition,
): Promise<LspDefinition[]> {
  const response = await pool.sendRequest(proc, "definition", {
    file: filePath,
    line: position.line + 1,      // tsserver 用 1-indexed
    offset: position.character + 1,
  }) as { file?: string; start?: { line: number; offset: number }; end?: { line: number; offset: number } }[] | undefined;

  if (!response || !Array.isArray(response)) return [];

  return response.slice(0, 3).map(item => {
    const defFile = item.file ?? filePath;
    const startLine = (item.start?.line ?? 1) - 1;
    const startChar = (item.start?.offset ?? 1) - 1;
    const endLine = (item.end?.line ?? startLine + 1) - 1;
    const endChar = (item.end?.offset ?? 0) - 1;

    const snippet = readSnippet(defFile, startLine, endLine, 0);

    return {
      filePath: defFile,
      range: {
        start: { line: startLine, character: startChar },
        end: { line: endLine, character: endChar },
      },
      snippet,
    };
  });
}

/**
 * 查找引用（使用现场）
 * ADR-0010：最多 N=5，同文件优先
 */
async function queryReferences(
  pool: import("./tsserver-pool.ts").TsserverPool,
  proc: TsserverProcess,
  filePath: string,
  position: LspPosition,
  _generationCycleId: string,
): Promise<LspReference[]> {
  const response = await pool.sendRequest(proc, "references", {
    file: filePath,
    line: position.line + 1,
    offset: position.character + 1,
  }) as { refs?: Array<{ file: string; start: { line: number; offset: number }; end: { line: number; offset: number } }> } | undefined;

  if (!response?.refs) return [];

  const refs = response.refs;

  // 同文件优先排序（ADR-0010）
  const sorted = [
    ...refs.filter(r => r.file === filePath),
    ...refs.filter(r => r.file !== filePath),
  ];

  return sorted.slice(0, MAX_REFERENCES).map(ref => {
    const startLine = (ref.start.line ?? 1) - 1;
    const endLine = (ref.end.line ?? startLine + 1) - 1;
    const snippet = readSnippet(ref.file, startLine, endLine, CONTEXT_LINES);

    return {
      filePath: ref.file,
      range: {
        start: { line: startLine, character: (ref.start.offset ?? 1) - 1 },
        end: { line: endLine, character: (ref.end.offset ?? 0) - 1 },
      },
      snippet,
    };
  });
}

/**
 * hover 签名
 */
async function queryHover(
  pool: import("./tsserver-pool.ts").TsserverPool,
  proc: TsserverProcess,
  filePath: string,
  position: LspPosition,
): Promise<LspHover | undefined> {
  const response = await pool.sendRequest(proc, "quickinfo", {
    file: filePath,
    line: position.line + 1,
    offset: position.character + 1,
  }) as { displayString?: string; documentation?: string } | undefined;

  if (!response?.displayString) return undefined;

  return {
    signature: response.displayString,
    documentation: response.documentation,
  };
}

/**
 * 读取文件指定行的代码片段（含上下文行）
 */
function readSnippet(
  filePath: string,
  startLine: number,
  endLine: number,
  contextLines: number,
): string {
  if (!existsSync(filePath)) return "(文件不存在)";

  try {
    const lines = readFileSync(filePath, "utf-8").split("\n");
    const from = Math.max(0, startLine - contextLines);
    const to = Math.min(lines.length - 1, endLine + contextLines);
    return lines.slice(from, to + 1).join("\n");
  } catch {
    return "(读取失败)";
  }
}
