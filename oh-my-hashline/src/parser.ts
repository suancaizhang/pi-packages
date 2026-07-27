/**
 * oh-my-hashline — 补丁解析器
 *
 * 解析 LLM 输出的 Hashline wire format：
 *
 * ```
 * <<<hashline:CHUNKHASH>>>
 * <<<search>>>
 * ... 原始代码 ...
 * <<<replace>>>
 * ... 新代码 ...
 * <<<end>>>
 * ```
 *
 * 实现 ADR-0006：chunk-hash + SEARCH/REPLACE 格式
 */

import type { PatchBlock, ParsedPatch } from "./types.ts";

const MARKER_HASHLINE = /^<<<hashline:([0-9a-f]{8,64})>>>/;
const MARKER_SEARCH = /^<<<search>>>/;
const MARKER_REPLACE = /^<<<replace>>>/;
const MARKER_END = /^<<<end>>>/;

type ParseState = "idle" | "in-search" | "in-replace";

/**
 * 解析 LLM 输出中的 Hashline 补丁块
 * 支持多个补丁块，格式不符合的直接跳过并记录警告
 */
export function parsePatch(llmOutput: string): ParsedPatch {
  const blocks: PatchBlock[] = [];
  const warnings: string[] = [];

  const lines = llmOutput.split("\n");
  let state: ParseState = "idle";
  let currentHash: string | null = null;
  let searchLines: string[] = [];
  let replaceLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";

    switch (state) {
      case "idle": {
        const m = line.match(MARKER_HASHLINE);
        if (m && m[1]) {
          currentHash = m[1];
          searchLines = [];
          replaceLines = [];
          state = "idle"; // 等待 search 标记
          // 立即检查下一行是否是 <<<search>>>
          // 使用 fall-through 逻辑：state 暂时保持 idle，下次循环进入 search-wait
          state = "waiting-search" as ParseState;
        }
        break;
      }

      case ("waiting-search" as ParseState): {
        if (MARKER_SEARCH.test(line)) {
          state = "in-search";
        } else if (line.trim() === "") {
          // 空行跳过
        } else {
          warnings.push(`补丁块 ${currentHash}: 期望 <<<search>>>，得到: ${line.slice(0, 40)}`);
          state = "idle";
          currentHash = null;
        }
        break;
      }

      case "in-search": {
        if (MARKER_REPLACE.test(line)) {
          state = "in-replace";
        } else {
          searchLines.push(line);
        }
        break;
      }

      case "in-replace": {
        if (MARKER_END.test(line)) {
          // 完成一个补丁块
          if (!currentHash) {
            warnings.push("补丁块缺少 hash，已跳过");
            state = "idle";
            break;
          }

          const search = searchLines.join("\n");
          const replace = replaceLines.join("\n");

          if (!search.trim()) {
            warnings.push(`补丁块 ${currentHash}: SEARCH 片段为空，已跳过`);
            state = "idle";
            currentHash = null;
            break;
          }

          blocks.push({ chunkHash: currentHash, search, replace });
          state = "idle";
          currentHash = null;
          searchLines = [];
          replaceLines = [];
        } else {
          replaceLines.push(line);
        }
        break;
      }
    }
  }

  // 未关闭的补丁块
  if (state !== "idle" && currentHash) {
    warnings.push(`补丁块 ${currentHash}: 未找到 <<<end>>>，已丢弃`);
  }

  return { blocks, warnings };
}

/**
 * 生成 Hashline wire format（用于 LLM prompt 示例）
 */
export function formatPatchBlock(block: PatchBlock): string {
  return [
    `<<<hashline:${block.chunkHash}>>>`,
    `<<<search>>>`,
    block.search,
    `<<<replace>>>`,
    block.replace,
    `<<<end>>>`,
  ].join("\n");
}

/**
 * 生成完整补丁 prompt 示例（用于注入 LLM system prompt）
 */
export function buildPatchPromptExample(): string {
  return `
## Hashline 编辑格式

若需修改文件，请使用以下格式输出补丁块。每个补丁块包含：
- 目标 chunk 的 hash（由工具提供）
- SEARCH 片段：原文件中要被替换的完整代码片段（必须精确匹配）
- REPLACE 片段：替换后的新代码

\`\`\`
<<<hashline:CHUNK_HASH_HERE>>>
<<<search>>>
// 这里是要被替换的原始代码
function oldName() {
  return 1;
}
<<<replace>>>
// 这里是替换后的新代码
function newName() {
  return 2;
}
<<<end>>>
\`\`\`

注意：
- SEARCH 片段必须与原文件精确匹配（不能有多余的空格或换行）
- 一次可以输出多个补丁块
- CHUNK_HASH_HERE 必须替换为工具提供的实际 hash 值
`.trim();
}
