/**
 * oh-my-hashline — AST 分块器
 *
 * 实现 ADR-0007 三层降级：
 *   1. 函数级 AST（TypeScript/JavaScript）
 *   2. 顶层声明级 AST（容错解析，语法错误时降级）
 *   3. 固定行数（非 TS/JS 文件或 AST 完全不可用时）
 *
 * 使用 TypeScript Compiler API 原生容错解析能力
 */

import * as ts from "typescript";
import { hashContent } from "./hash.ts";
import type { Chunk, ChunkedFile, ChunkGranularity } from "./types.ts";

/** 固定行数分块大小 */
const FIXED_CHUNK_LINES = 50;

/** 函数级 AST 的最大 chunk 数（超出时降级到顶层声明级，ADR-0007） */
const MAX_FUNCTION_CHUNKS = 200;

/** TypeScript/JavaScript 文件扩展名 */
const TS_EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"]);

/**
 * 对文件内容进行分块
 * @param filePath 文件路径（用于判断语言和埋点）
 * @param content 文件内容
 */
export function chunkFile(filePath: string, content: string): ChunkedFile {
  const ext = getExtension(filePath);
  const fileHash = hashContent(content);

  // 非 TS/JS 文件直接走固定行数
  if (!TS_EXTENSIONS.has(ext)) {
    return buildFixedLineChunks(filePath, content, fileHash);
  }

  // 尝试函数级 AST 分块
  try {
    const result = tryFunctionLevelChunks(filePath, content, fileHash);
    if (result) return result;
  } catch {
    // 降级
  }

  // 降级到顶层声明级（容错解析）
  try {
    const result = tryTopLevelChunks(filePath, content, fileHash);
    if (result) return result;
  } catch {
    // 再降级
  }

  // 最终降级：固定行数
  return buildFixedLineChunks(filePath, content, fileHash);
}

/**
 * 尝试函数级 AST 分块
 * 如果函数数量超出上限，返回 undefined 触发降级
 */
function tryFunctionLevelChunks(
  filePath: string,
  content: string,
  fileHash: string,
): ChunkedFile | undefined {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true, // setParentNodes
    getScriptKind(filePath),
  );

  // 检查是否有严重语法错误（容错解析时仍能拿到 AST，但 error 节点多时降级）
  const diagnostics = (sourceFile as unknown as { parseDiagnostics?: ts.Diagnostic[] }).parseDiagnostics;
  const errorCount = diagnostics?.filter(d => d.category === ts.DiagnosticCategory.Error).length ?? 0;
  if (errorCount > 10) return undefined; // 错误太多，降级

  const lines = content.split("\n");
  const chunks: Chunk[] = [];

  // 收集所有函数声明、方法声明、箭头函数（赋值给变量的）
  function visit(node: ts.Node): void {
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isMethodDeclaration(node) ||
      ts.isConstructorDeclaration(node) ||
      ts.isGetAccessorDeclaration(node) ||
      ts.isSetAccessorDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isArrowFunction(node)
    ) {
      const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
      const startLine = start.line + 1;
      const endLine = end.line + 1;

      // 跳过单行小函数（如 arrow functions 作为参数）
      if (endLine - startLine < 2 && !ts.isFunctionDeclaration(node) && !ts.isMethodDeclaration(node)) {
        ts.forEachChild(node, visit);
        return;
      }

      const chunkContent = lines.slice(startLine - 1, endLine).join("\n");
      const symbolName = getSymbolName(node);

      chunks.push({
        hash: hashContent(chunkContent),
        content: chunkContent,
        startLine,
        endLine,
        granularity: "function",
        symbolName,
      });
      return; // 不递归进函数体（避免嵌套函数重复计入）
    }
    ts.forEachChild(node, visit);
  }

  ts.forEachChild(sourceFile, visit);

  // 超出最大 chunk 数，降级
  if (chunks.length > MAX_FUNCTION_CHUNKS) return undefined;

  // 如果没有找到任何函数，降级到顶层声明级
  if (chunks.length === 0) return undefined;

  // 补充未被函数覆盖的行（顶层导入、类型声明等）
  const covered = new Set<number>();
  for (const c of chunks) {
    for (let i = c.startLine; i <= c.endLine; i++) covered.add(i);
  }

  const uncoveredGroups = collectUncoveredLines(lines, covered);
  for (const group of uncoveredGroups) {
    const chunkContent = lines.slice(group.start - 1, group.end).join("\n");
    chunks.push({
      hash: hashContent(chunkContent),
      content: chunkContent,
      startLine: group.start,
      endLine: group.end,
      granularity: "function",
    });
  }

  // 按行号排序
  chunks.sort((a, b) => a.startLine - b.startLine);

  return { filePath, fileHash, chunks, granularity: "function" };
}

/**
 * 顶层声明级分块（容错解析，ADR-0007）
 */
function tryTopLevelChunks(
  filePath: string,
  content: string,
  fileHash: string,
): ChunkedFile | undefined {
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.Latest,
    true,
    getScriptKind(filePath),
  );

  const lines = content.split("\n");
  const chunks: Chunk[] = [];

  // 只取顶层 statement
  for (const stmt of sourceFile.statements) {
    const start = sourceFile.getLineAndCharacterOfPosition(stmt.getStart(sourceFile));
    const end = sourceFile.getLineAndCharacterOfPosition(stmt.getEnd());
    const startLine = start.line + 1;
    const endLine = end.line + 1;
    const chunkContent = lines.slice(startLine - 1, endLine).join("\n");
    const symbolName = getTopLevelSymbolName(stmt);

    chunks.push({
      hash: hashContent(chunkContent),
      content: chunkContent,
      startLine,
      endLine,
      granularity: "toplevel",
      symbolName,
    });
  }

  if (chunks.length === 0) return undefined;

  return { filePath, fileHash, chunks, granularity: "toplevel" };
}

/**
 * 固定行数分块（最终降级，ADR-0007）
 */
function buildFixedLineChunks(
  filePath: string,
  content: string,
  fileHash: string,
): ChunkedFile {
  const lines = content.split("\n");
  const chunks: Chunk[] = [];

  for (let i = 0; i < lines.length; i += FIXED_CHUNK_LINES) {
    const startLine = i + 1;
    const endLine = Math.min(i + FIXED_CHUNK_LINES, lines.length);
    const chunkContent = lines.slice(i, endLine).join("\n");

    chunks.push({
      hash: hashContent(chunkContent),
      content: chunkContent,
      startLine,
      endLine,
      granularity: "fixed-lines",
    });
  }

  // 空文件
  if (chunks.length === 0) {
    chunks.push({
      hash: hashContent(""),
      content: "",
      startLine: 1,
      endLine: 1,
      granularity: "fixed-lines",
    });
  }

  return { filePath, fileHash, chunks, granularity: "fixed-lines" };
}

// ── 工具函数 ──────────────────────────────────────────────────────────────

function getExtension(filePath: string): string {
  const idx = filePath.lastIndexOf(".");
  return idx >= 0 ? filePath.slice(idx).toLowerCase() : "";
}

function getScriptKind(filePath: string): ts.ScriptKind {
  const ext = getExtension(filePath);
  switch (ext) {
    case ".ts": case ".mts": case ".cts": return ts.ScriptKind.TS;
    case ".tsx": return ts.ScriptKind.TSX;
    case ".js": case ".mjs": case ".cjs": return ts.ScriptKind.JS;
    case ".jsx": return ts.ScriptKind.JSX;
    default: return ts.ScriptKind.Unknown;
  }
}

function getSymbolName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isMethodDeclaration(node) && ts.isIdentifier(node.name)) return node.name.text;
  if (ts.isConstructorDeclaration(node)) return "constructor";
  if (ts.isGetAccessorDeclaration(node) && ts.isIdentifier(node.name)) return `get ${node.name.text}`;
  if (ts.isSetAccessorDeclaration(node) && ts.isIdentifier(node.name)) return `set ${node.name.text}`;
  // 箭头函数/函数表达式：尝试从变量声明中拿名字
  const parent = node.parent;
  if (parent && ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
    return parent.name.text;
  }
  return undefined;
}

function getTopLevelSymbolName(node: ts.Node): string | undefined {
  if (ts.isFunctionDeclaration(node) && node.name) return node.name.text;
  if (ts.isClassDeclaration(node) && node.name) return node.name.text;
  if (ts.isInterfaceDeclaration(node)) return node.name.text;
  if (ts.isTypeAliasDeclaration(node)) return node.name.text;
  if (ts.isEnumDeclaration(node)) return node.name.text;
  if (ts.isVariableStatement(node)) {
    const decls = node.declarationList.declarations;
    if (decls.length > 0 && decls[0] && ts.isIdentifier(decls[0].name)) {
      return decls[0].name.text;
    }
  }
  if (ts.isExportDeclaration(node)) return "export";
  if (ts.isImportDeclaration(node)) return "import";
  return undefined;
}

/** 收集未被函数覆盖的行，返回连续段 */
function collectUncoveredLines(
  lines: string[],
  covered: Set<number>,
): Array<{ start: number; end: number }> {
  const groups: Array<{ start: number; end: number }> = [];
  let groupStart: number | null = null;

  for (let i = 1; i <= lines.length; i++) {
    const line = lines[i - 1] ?? "";
    const isEmpty = line.trim() === "";
    if (!covered.has(i) && !isEmpty) {
      if (groupStart === null) groupStart = i;
    } else {
      if (groupStart !== null) {
        groups.push({ start: groupStart, end: i - 1 });
        groupStart = null;
      }
    }
  }
  if (groupStart !== null) {
    groups.push({ start: groupStart, end: lines.length });
  }

  return groups;
}
