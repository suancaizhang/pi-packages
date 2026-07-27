/**
 * oh-my-hashline — pi 扩展入口
 *
 * 注册工具：
 *   hashline_chunk  — 对文件进行 AST 分块，返回 chunk 列表和 hash
 *   hashline_apply  — 应用 Hashline 补丁块到文件
 *   hashline_diff   — 预览补丁内容（不写入磁盘）
 *
 * 注册命令：
 *   /hl:help        — 显示 Hashline wire format 说明
 *   /hl:chunk       — 手动分块指定文件（调试用）
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { chunkFile } from "../../src/chunker.ts";
import { parsePatch, buildPatchPromptExample, formatPatchBlock } from "../../src/parser.ts";
import { applyPatch, writePatchResult } from "../../src/applier.ts";
import { hashFile } from "../../src/hash.ts";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

export default function (pi: ExtensionAPI) {

  // ── 工具：hashline_chunk ────────────────────────────────────────────────

  pi.registerTool({
    name: "hashline_chunk",
    label: "Hashline 文件分块",
    description: [
      "对指定文件进行 AST 语义分块，返回每个 chunk 的 hash、内容、行范围和符号名。",
      "在使用 hashline_apply 修改文件前，必须先调用此工具获取 chunk hash。",
      "分块粒度按优先级降级：函数级 AST → 顶层声明级 → 固定行数。",
    ].join("\n"),
    parameters: {
      type: "object" as const,
      properties: {
        file_path: { type: "string", description: "要分块的文件路径（相对于 cwd 或绝对路径）" },
        show_content: { type: "boolean", description: "是否在结果中包含每个 chunk 的代码内容（默认 false）" },
      },
      required: ["file_path"],
    },
    async execute(_toolCallId, params: { file_path: string; show_content?: boolean }, _signal, _onUpdate, ctx) {
      const filePath = resolve(ctx.cwd, params.file_path);

      if (!existsSync(filePath)) {
        throw new Error(`文件不存在: ${filePath}`);
      }

      const content = readFileSync(filePath, "utf-8");
      const chunked = chunkFile(filePath, content);

      const chunkSummary = chunked.chunks.map(c => ({
        hash: c.hash,
        lines: `${c.startLine}-${c.endLine}`,
        granularity: c.granularity,
        symbol: c.symbolName ?? "(匿名)",
        ...(params.show_content ? { content: c.content } : {}),
      }));

      const text = [
        `文件: ${filePath}`,
        `整文件 hash: ${chunked.fileHash}`,
        `分块粒度: ${chunked.granularity}`,
        `chunk 数量: ${chunked.chunks.length}`,
        ``,
        `chunks:`,
        ...chunkSummary.map(c =>
          `  [${c.hash}] L${c.lines} (${c.granularity}) ${c.symbol}` +
          (params.show_content && (c as any).content ? `\n    ${(c as any).content.split("\n").slice(0, 3).join("\n    ")}` : "")
        ),
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: { filePath, fileHash: chunked.fileHash, granularity: chunked.granularity, chunkCount: chunked.chunks.length, chunks: chunkSummary },
      };
    },
  });

  // ── 工具：hashline_apply ────────────────────────────────────────────────

  pi.registerTool({
    name: "hashline_apply",
    label: "Hashline 应用补丁",
    description: [
      "将 Hashline 格式的补丁块应用到文件。",
      "补丁格式：",
      "  <<<hashline:CHUNK_HASH>>>",
      "  <<<search>>>",
      "  （原始代码，必须精确匹配）",
      "  <<<replace>>>",
      "  （新代码）",
      "  <<<end>>>",
      "",
      "应用前会进行两级冲突检测（整文件 hash + 目标 chunk hash）。",
      "SEARCH 片段精确匹配失败时，自动尝试模糊定位。",
    ].join("\n"),
    parameters: {
      type: "object" as const,
      properties: {
        file_path: { type: "string", description: "目标文件路径（相对于 cwd 或绝对路径）" },
        file_hash: { type: "string", description: "分块时获得的整文件 hash（用于冲突检测）" },
        patch: { type: "string", description: "Hashline 格式的补丁内容（一或多个补丁块）" },
        dry_run: { type: "boolean", description: "是否仅预览结果，不写入磁盘（默认 false）" },
      },
      required: ["file_path", "file_hash", "patch"],
    },
    async execute(_toolCallId, params: { file_path: string; file_hash: string; patch: string; dry_run?: boolean }, _signal, _onUpdate, ctx) {
      const filePath = resolve(ctx.cwd, params.file_path);

      // 解析补丁
      const parsed = parsePatch(params.patch);

      if (parsed.warnings.length > 0) {
        console.warn("[hashline] 解析警告:", parsed.warnings.join("; "));
      }

      if (parsed.blocks.length === 0) {
        throw new Error(
          `未找到有效的补丁块。解析警告:\n${parsed.warnings.join("\n") || "（无）"}\n\n${buildPatchPromptExample()}`
        );
      }

      // 应用补丁
      const result = await applyPatch({
        filePath,
        fileHash: params.file_hash,
        blocks: parsed.blocks,
      });

      if (!result.ok) {
        const e = result.error;
        let msg: string;
        switch (e.type) {
          case "file-not-found":
            msg = `文件不存在: ${e.filePath}`;
            break;
          case "chunk-hash-mismatch":
            msg = `chunk hash 不匹配 [${e.chunkHash}]：文件已被外部修改，请重新获取 chunk（hashline_chunk）后重试`;
            break;
          case "search-not-found":
            msg = `SEARCH 片段未找到 [chunk:${e.chunkHash}]:\n${e.search.slice(0, 200)}\n\n请检查 SEARCH 片段是否与文件内容精确匹配`;
            break;
          case "search-ambiguous":
            msg = `SEARCH 片段匹配到 ${e.matchCount} 处 [chunk:${e.chunkHash}]，请添加更多上下文使其唯一:\n${e.search.slice(0, 200)}`;
            break;
          case "fuzzy-match-failed":
            msg = `模糊定位也失败了 [chunk:${e.chunkHash}]，SEARCH 片段与文件内容差异过大，请重新获取 chunk`;
            break;
          default:
            msg = `应用错误: ${JSON.stringify(e)}`;
        }
        throw new Error(msg);
      }

      // 写入磁盘
      if (!params.dry_run) {
        writePatchResult(filePath, result.newContent);
      }

      const lines = result.newContent.split("\n").length;
      const text = params.dry_run
        ? `[dry_run] 补丁预览成功（未写入磁盘）\n新文件 hash: ${result.newFileHash}\n行数: ${lines}`
        : `补丁已应用\n文件: ${filePath}\n新文件 hash: ${result.newFileHash}\n行数: ${lines}\n补丁块数: ${parsed.blocks.length}`;

      return {
        content: [{ type: "text", text }],
        details: {
          filePath,
          newFileHash: result.newFileHash,
          blockCount: parsed.blocks.length,
          warnings: parsed.warnings,
          dryRun: params.dry_run ?? false,
        },
      };
    },
  });

  // ── 工具：hashline_diff ──────────────────────────────────────────────────

  pi.registerTool({
    name: "hashline_diff",
    label: "Hashline 补丁预览",
    description: "预览 Hashline 补丁的变更内容（不写入磁盘），显示 SEARCH→REPLACE 对比。",
    parameters: {
      type: "object" as const,
      properties: {
        patch: { type: "string", description: "Hashline 格式的补丁内容" },
      },
      required: ["patch"],
    },
    async execute(_toolCallId, params: { patch: string }) {
      const parsed = parsePatch(params.patch);
      if (parsed.blocks.length === 0) {
        throw new Error("未找到有效的补丁块");
      }

      const lines: string[] = [`共 ${parsed.blocks.length} 个补丁块：`, ""];
      for (const block of parsed.blocks) {
        lines.push(`── chunk: ${block.chunkHash} ──`);
        lines.push("SEARCH:");
        lines.push(...block.search.split("\n").map(l => `  - ${l}`));
        lines.push("REPLACE:");
        lines.push(...block.replace.split("\n").map(l => `  + ${l}`));
        lines.push("");
      }

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: { blockCount: parsed.blocks.length, warnings: parsed.warnings },
      };
    },
  });

  // ── 命令 ────────────────────────────────────────────────────────────────

  pi.registerCommand("hl:help", {
    description: "oh-my-hashline: 显示 Hashline wire format 使用说明",
    handler: async (_args, ctx) => {
      ctx.ui.notify(buildPatchPromptExample(), "info");
    },
  });

  pi.registerCommand("hl:chunk", {
    description: "oh-my-hashline: 手动分块文件（调试用）。用法: /hl:chunk <文件路径>",
    handler: async (args, ctx) => {
      const filePath = args.trim();
      if (!filePath) {
        ctx.ui.notify("用法: /hl:chunk <文件路径>", "warning");
        return;
      }
      const absPath = resolve(ctx.cwd, filePath);
      if (!existsSync(absPath)) {
        ctx.ui.notify(`文件不存在: ${absPath}`, "error");
        return;
      }
      const content = readFileSync(absPath, "utf-8");
      const chunked = chunkFile(absPath, content);
      const summary = [
        `文件: ${absPath}`,
        `整文件 hash: ${chunked.fileHash}`,
        `分块粒度: ${chunked.granularity}`,
        `chunk 数: ${chunked.chunks.length}`,
        ...chunked.chunks.slice(0, 10).map(c =>
          `  [${c.hash.slice(0, 8)}] L${c.startLine}-${c.endLine} ${c.symbolName ?? "(匿名)"}`
        ),
        chunked.chunks.length > 10 ? `  ... 还有 ${chunked.chunks.length - 10} 个 chunk` : "",
      ].filter(Boolean).join("\n");
      ctx.ui.notify(summary, "info");
    },
  });
}
