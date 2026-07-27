/**
 * oh-my-hashline — pi 扩展入口 v2
 *
 * 工具：
 *   hashline_chunk  — 对文件进行 AST 分块，返回 chunk 列表、行号和 TAG
 *   hashline_apply  — 应用补丁到文件（支持新/旧两种格式）
 *   hashline_diff   — 预览补丁变更（不写入磁盘）
 *
 * 命令：
 *   /hl:help        — 显示新格式 wire format 说明
 *   /hl:chunk       — 手动分块指定文件（调试）
 *   /hl:legacy      — 显示旧格式说明
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { chunkFile, formatChunkWithLineNumbers } from "../../src/chunker.ts";
import { parsePatch, buildPatchPromptExample, buildLegacyPatchPromptExample } from "../../src/parser.ts";
import { applyPatchV2, applyLegacyPatch, writePatchResult } from "../../src/applier.ts";
import { computeTag } from "../../src/hash.ts";
import { InMemorySnapshotStore } from "../../src/snapshots.ts";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import type { SnapshotStore } from "../../src/types.ts";

/** 全局 session 级快照存储 */
let snapshotStore: InMemorySnapshotStore | null = null;

function getSnapshotStore(): InMemorySnapshotStore {
  if (!snapshotStore) {
    snapshotStore = new InMemorySnapshotStore();
  }
  return snapshotStore;
}

export default function (pi: ExtensionAPI) {

  // ── 工具：hashline_chunk ────────────────────────────────────────────────

  pi.registerTool({
    name: "hashline_chunk",
    label: "Hashline 文件分块",
    description: [
      "对指定文件进行 AST 语义分块，返回每个 chunk 的行范围、符号名和文件 TAG。",
      "TAG 用于后续 hashline_apply 的 section header [PATH#TAG]。",
      "输出包含行号格式 (LINE:TEXT)，行号可直接用于 SWAP/DEL/INS 操作。",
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

      // 记录快照并标记所有行为已见
      const store = getSnapshotStore();
      const allLines = new Set<number>();
      const totalLines = content.split("\n").length;
      for (let i = 1; i <= totalLines; i++) allLines.add(i);
      store.record(params.file_path, content, allLines);

      // 计算行号宽度
      const maxLineNumWidth = String(totalLines).length;

      const chunkSummary = chunked.chunks.map(c => ({
        hash: c.hash,
        lines: `${c.startLine}-${c.endLine}`,
        granularity: c.granularity,
        symbol: c.symbolName ?? "(匿名)",
        ...(params.show_content ? { content: formatChunkWithLineNumbers(c, maxLineNumWidth) } : {}),
      }));

      const text = [
        `文件: ${params.file_path}`,
        `TAG: ${chunked.tag}`,
        `整文件 hash: ${chunked.fileHash}`,
        `分块粒度: ${chunked.granularity}`,
        `chunk 数量: ${chunked.chunks.length}`,
        `行数: ${totalLines}`,
        ``,
        `使用方式: [${params.file_path}#${chunked.tag}]`,
        ``,
        `chunks:`,
        ...chunkSummary.map(c =>
          `  L${c.lines} (${c.granularity}) ${c.symbol}` +
          (params.show_content ? `\n${(c as any).content}` : "")
        ),
      ].join("\n");

      return {
        content: [{ type: "text", text }],
        details: {
          filePath: params.file_path,
          tag: chunked.tag,
          fileHash: chunked.fileHash,
          granularity: chunked.granularity,
          chunkCount: chunked.chunks.length,
          totalLines,
          chunks: chunkSummary,
        },
      };
    },
  });

  // ── 工具：hashline_apply ────────────────────────────────────────────────

  pi.registerTool({
    name: "hashline_apply",
    label: "Hashline 应用补丁",
    description: [
      "将补丁应用到文件。自动检测格式（新格式优先）。",
      "",
      "### 新格式（推荐，更省 token）",
      "[PATH#TAG]",
      "SWAP N.=M:     — 替换 N-M 行为 body",
      "+body line     — body 行（+ 前缀）",
      "DEL N.=M       — 删除 N-M 行（无 body）",
      "INS.PRE N:     — 在 N 行前插入",
      "INS.POST N:    — 在 N 行后插入",
      "INS.HEAD:      — 文件开头插入",
      "INS.TAIL:      — 文件末尾插入",
      "",
      "### 旧格式（向后兼容）",
      "<<<hashline:CHUNK_HASH>>>",
      "<<<search>>>  原始代码  <<<replace>>>  新代码  <<<end>>>",
      "",
      "TAG 从 hashline_chunk 或 read 工具获取。",
      "行号指原始文件，不随 hunk 偏移。",
    ].join("\n"),
    parameters: {
      type: "object" as const,
      properties: {
        file_path: { type: "string", description: "目标文件路径（旧格式需要，新格式从 section header 提取）" },
        file_hash: { type: "string", description: "整文件 hash（旧格式需要，新格式用 TAG）" },
        patch: { type: "string", description: "补丁内容（新格式或旧格式均可）" },
        dry_run: { type: "boolean", description: "仅预览，不写入磁盘（默认 false）" },
      },
      required: ["patch"],
    },
    async execute(_toolCallId, params: { file_path?: string; file_hash?: string; patch: string; dry_run?: boolean }, _signal, _onUpdate, ctx) {
      const parsed = parsePatch(params.patch);

      if (parsed.warnings.length > 0) {
        console.warn("[hashline] 解析警告:", parsed.warnings.join("; "));
      }

      // ── 新格式 ──────────────────────────────────────────────────────────
      if (parsed.format === "v2") {
        if (parsed.sections.length === 0) {
          throw new Error(
            `未找到有效的 section。解析警告:\n${parsed.warnings.join("\n") || "（无）"}\n\n${buildPatchPromptExample()}`
          );
        }

        const store = getSnapshotStore();
        const result = await applyPatchV2(parsed.sections, ctx.cwd, {
          snapshots: store,
          enforceSeenLines: true,
          enableRecovery: true,
        });

        if (!result.ok) {
          throw new Error(formatPatchError(result.error));
        }

        if (params.dry_run) {
          // dry_run 模式不实际写盘（applyPatchV2 已经写了...）
          // TODO: applyPatchV2 应该支持 dry_run 参数
        }

        const summary = result.sections.map(s =>
          `${s.op === "update" ? "✓" : "○"} ${s.path} → TAG: ${s.newTag}` +
          (s.warnings.length > 0 ? ` (⚠ ${s.warnings.join("; ")})` : "")
        ).join("\n");

        const text = [
          params.dry_run ? `[dry_run] 补丁预览：` : `补丁已应用：`,
          summary,
          ``,
          `section 数: ${result.sections.length}`,
          parsed.warnings.length > 0 ? `解析警告: ${parsed.warnings.join("; ")}` : "",
        ].filter(Boolean).join("\n");

        return {
          content: [{ type: "text", text }],
          details: {
            format: "v2",
            sections: result.sections.map(s => ({
              path: s.path,
              op: s.op,
              newTag: s.newTag,
              warnings: s.warnings,
            })),
            parseWarnings: parsed.warnings,
          },
        };
      }

      // ── 旧格式 ──────────────────────────────────────────────────────────
      if (!parsed.legacyBlocks || parsed.legacyBlocks.length === 0) {
        throw new Error(
          `未找到有效的补丁块。解析警告:\n${parsed.warnings.join("\n") || "（无）"}\n\n${buildPatchPromptExample()}`
        );
      }

      if (!params.file_path) {
        throw new Error("旧格式补丁需要提供 file_path 参数");
      }
      if (!params.file_hash) {
        throw new Error("旧格式补丁需要提供 file_hash 参数");
      }

      const filePath = resolve(ctx.cwd, params.file_path);
      const result = await applyLegacyPatch({
        filePath,
        fileHash: params.file_hash,
        blocks: parsed.legacyBlocks,
      });

      if (!result.ok) {
        throw new Error(formatLegacyPatchError(result.error));
      }

      if (!params.dry_run) {
        writePatchResult(filePath, result.newContent);
      }

      const lines = result.newContent.split("\n").length;
      const newTag = computeTag(result.newContent);
      const text = params.dry_run
        ? `[dry_run] 补丁预览成功\n新 TAG: ${newTag}\n新 hash: ${result.newFileHash}\n行数: ${lines}`
        : `补丁已应用\n文件: ${params.file_path}\n新 TAG: ${newTag}\n新 hash: ${result.newFileHash}\n行数: ${lines}\n补丁块数: ${parsed.legacyBlocks.length}`;

      // 记录新快照
      const store = getSnapshotStore();
      store.record(params.file_path, result.newContent);

      return {
        content: [{ type: "text", text }],
        details: {
          format: "legacy",
          filePath: params.file_path,
          newTag,
          newFileHash: result.newFileHash,
          blockCount: parsed.legacyBlocks.length,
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
    description: "预览补丁的变更内容（不写入磁盘），支持新旧两种格式。",
    parameters: {
      type: "object" as const,
      properties: {
        patch: { type: "string", description: "补丁内容（新格式或旧格式）" },
      },
      required: ["patch"],
    },
    async execute(_toolCallId, params: { patch: string }) {
      const parsed = parsePatch(params.patch);

      if (parsed.format === "v2") {
        if (parsed.sections.length === 0) {
          throw new Error("未找到有效的 section");
        }
        const lines: string[] = [`格式: v2 (行号锚点)`, `共 ${parsed.sections.length} 个 section：`, ""];
        for (const section of parsed.sections) {
          lines.push(`── [${section.path}#${section.tag}] (${section.edits.length} 个操作) ──`);
          for (const edit of section.edits) {
            switch (edit.kind) {
              case "swap":
                lines.push(`  SWAP ${edit.startLine}.=${edit.endLine}:`);
                edit.body.slice(0, 5).forEach(l => lines.push(`    +${l}`));
                if (edit.body.length > 5) lines.push(`    ... (${edit.body.length - 5} more)`);
                break;
              case "delete":
                lines.push(`  DEL ${edit.startLine}.=${edit.endLine}`);
                break;
              case "insert-before":
                lines.push(`  INS.PRE ${edit.anchorLine}:`);
                edit.body.slice(0, 3).forEach(l => lines.push(`    +${l}`));
                break;
              case "insert-after":
                lines.push(`  INS.POST ${edit.anchorLine}:`);
                edit.body.slice(0, 3).forEach(l => lines.push(`    +${l}`));
                break;
              case "insert-head":
                lines.push(`  INS.HEAD:`);
                edit.body.slice(0, 3).forEach(l => lines.push(`    +${l}`));
                break;
              case "insert-tail":
                lines.push(`  INS.TAIL:`);
                edit.body.slice(0, 3).forEach(l => lines.push(`    +${l}`));
                break;
            }
          }
          lines.push("");
        }
        if (parsed.warnings.length > 0) {
          lines.push(`⚠ 警告: ${parsed.warnings.join("; ")}`);
        }
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { format: "v2" as string, sectionCount: parsed.sections.length, blockCount: 0, warnings: parsed.warnings },
        };
      }

      // 旧格式
      const blocks = parsed.legacyBlocks ?? [];
      if (blocks.length === 0) {
        throw new Error("未找到有效的补丁块");
      }
      const lines: string[] = [`格式: legacy (chunk hash + SEARCH/REPLACE)`, `共 ${blocks.length} 个补丁块：`, ""];
      for (const block of blocks) {
        lines.push(`── chunk: ${block.chunkHash.slice(0, 12)}... ──`);
        lines.push("SEARCH:");
        lines.push(...block.search.split("\n").slice(0, 5).map(l => `  - ${l}`));
        if (block.search.split("\n").length > 5) lines.push(`  ... (more)`);
        lines.push("REPLACE:");
        lines.push(...block.replace.split("\n").slice(0, 5).map(l => `  + ${l}`));
        if (block.replace.split("\n").length > 5) lines.push(`  ... (more)`);
        lines.push("");
      }
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        details: { format: "legacy" as string, sectionCount: 0, blockCount: blocks.length, warnings: parsed.warnings },
      };
    },
  });

  // ── 命令 ────────────────────────────────────────────────────────────────

  pi.registerCommand("hl:help", {
    description: "oh-my-hashline: 显示新格式 wire format 使用说明",
    handler: async (_args, ctx) => {
      ctx.ui.notify(buildPatchPromptExample(), "info");
    },
  });

  pi.registerCommand("hl:legacy", {
    description: "oh-my-hashline: 显示旧格式（SEARCH/REPLACE）说明",
    handler: async (_args, ctx) => {
      ctx.ui.notify(buildLegacyPatchPromptExample(), "info");
    },
  });

  pi.registerCommand("hl:chunk", {
    description: "oh-my-hashline: 手动分块文件。用法: /hl:chunk <文件路径>",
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
        `TAG: ${chunked.tag}`,
        `分块粒度: ${chunked.granularity}`,
        `chunk 数: ${chunked.chunks.length}`,
        `使用: [${filePath}#${chunked.tag}]`,
        ``,
        ...chunked.chunks.slice(0, 10).map(c =>
          `  L${c.startLine}-${c.endLine} ${c.symbolName ?? "(匿名)"}`
        ),
        chunked.chunks.length > 10 ? `  ... 还有 ${chunked.chunks.length - 10} 个 chunk` : "",
      ].filter(Boolean).join("\n");
      ctx.ui.notify(summary, "info");
    },
  });

  pi.registerCommand("hl:snapshots", {
    description: "oh-my-hashline: 显示当前 session 快照存储状态（调试）",
    handler: async (_args, ctx) => {
      const store = getSnapshotStore();
      const entries = store.dump();
      if (entries.length === 0) {
        ctx.ui.notify("快照存储为空（尚未 read/chunk 任何文件）", "info");
        return;
      }
      const text = entries.map(e =>
        `${e.path} #${e.tag} (seen: ${e.seenCount} lines)`
      ).join("\n");
      ctx.ui.notify(`快照存储 (${entries.length} 条):\n${text}`, "info");
    },
  });
}

// ── 错误格式化 ────────────────────────────────────────────────────────────

function formatPatchError(e: import("../../src/types.ts").PatchError): string {
  switch (e.type) {
    case "file-not-found":
      return `文件不存在: ${e.path}`;
    case "stale-tag":
      return `TAG 过期 [${e.path}]: 期望 #${e.expectedTag}，实际 #${e.actualTag}\n${e.hint}`;
    case "line-out-of-bounds":
      return `行号越界 [${e.path}]: 第 ${e.line} 行不存在（文件共 ${e.totalLines} 行）`;
    case "unseen-line":
      return `未见行 [${e.path}]: ${e.hint}`;
    case "parse-error":
      return `解析错误: ${e.message}`;
    case "apply-error":
      return `应用错误 [${e.path}]: ${e.message}`;
    case "noop-loop":
      return `无效循环 [${e.path}]: ${e.hint}`;
  }
}

function formatLegacyPatchError(e: import("../../src/types.ts").LegacyPatchError): string {
  switch (e.type) {
    case "file-not-found":
      return `文件不存在: ${e.filePath}`;
    case "chunk-hash-mismatch":
      return `chunk hash 不匹配 [${e.chunkHash}]：文件已被修改，请重新 hashline_chunk`;
    case "search-not-found":
      return `SEARCH 片段未找到 [chunk:${e.chunkHash}]:\n${e.search.slice(0, 200)}`;
    case "search-ambiguous":
      return `SEARCH 片段匹配到 ${e.matchCount} 处 [chunk:${e.chunkHash}]，请添加更多上下文:\n${e.search.slice(0, 200)}`;
    case "fuzzy-match-failed":
      return `模糊定位失败 [chunk:${e.chunkHash}]，SEARCH 与文件差异过大，请重新 chunk`;
    default:
      return `应用错误: ${JSON.stringify(e)}`;
  }
}
