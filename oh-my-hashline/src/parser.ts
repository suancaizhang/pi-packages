/**
 * oh-my-hashline — 补丁解析器 v2
 *
 * 支持两种格式：
 *
 * ── 新格式（借鉴 omp）──────────────────────────────────────────────────
 * [PATH#TAG]
 * SWAP N.=M:
 * +body line 1
 * +body line 2
 * DEL N.=M
 * INS.PRE N:
 * +inserted line
 * INS.POST N:
 * +inserted line
 * INS.HEAD:
 * +line at file start
 * INS.TAIL:
 * +line at file end
 *
 * ── 旧格式（向后兼容 v1）─────────────────────────────────────────────────
 * <<<hashline:CHUNK_HASH>>>
 * <<<search>>>
 * ... 原始代码 ...
 * <<<replace>>>
 * ... 新代码 ...
 * <<<end>>>
 */

import type { Edit, PatchSection, ParsedPatch, LegacyPatchBlock } from "./types.ts";

// ── 新格式解析 ────────────────────────────────────────────────────────────

/** Section header: [PATH#TAG] */
const SECTION_HEADER_RE = /^\[(.+?)#([0-9A-Fa-f]{4})\]$/;

/** SWAP N.=M: */
const SWAP_RE = /^SWAP\s+(\d+)\.=(\d+):$/;

/** DEL N.=M 或 DEL N */
const DEL_RE = /^DEL\s+(\d+)(?:\.=(\d+))?$/;

/** INS.PRE N: */
const INS_PRE_RE = /^INS\.PRE\s+(\d+):$/;

/** INS.POST N: */
const INS_POST_RE = /^INS\.POST\s+(\d+):$/;

/** INS.HEAD: */
const INS_HEAD_RE = /^INS\.HEAD:$/;

/** INS.TAIL: */
const INS_TAIL_RE = /^INS\.TAIL:$/;

/** Body row: +TEXT（+ 后面的内容就是文本，+ 单独出现代表空行） */
const BODY_ROW_RE = /^\+(.*)$/;

type ParseState = "idle" | "in-body";

/**
 * 解析新格式补丁
 */
export function parsePatchV2(input: string): ParsedPatch {
  const sections: PatchSection[] = [];
  const warnings: string[] = [];
  const lines = input.split("\n");

  let currentSection: PatchSection | null = null;
  let currentEdit: Edit | null = null;
  let state: ParseState = "idle";

  function flushEdit() {
    if (currentEdit && currentSection) {
      currentSection.edits.push(currentEdit);
    }
    currentEdit = null;
    state = "idle";
  }

  function flushSection() {
    flushEdit();
    if (currentSection && currentSection.edits.length > 0) {
      sections.push(currentSection);
    }
    currentSection = null;
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    // 空行跳过（body 状态除外）
    if (state !== "in-body" && trimmed === "") continue;

    // Section header
    const sectionMatch = line.match(SECTION_HEADER_RE);
    if (sectionMatch && sectionMatch[1] && sectionMatch[2]) {
      flushSection();
      currentSection = {
        path: sectionMatch[1],
        tag: sectionMatch[2].toUpperCase(),
        edits: [],
      };
      continue;
    }

    // 没有 section 时遇到操作指令，警告
    if (!currentSection) {
      // 检查是否是 omp 格式的操作但缺少 header
      if (SWAP_RE.test(trimmed) || DEL_RE.test(trimmed) || INS_PRE_RE.test(trimmed) ||
          INS_POST_RE.test(trimmed) || INS_HEAD_RE.test(trimmed) || INS_TAIL_RE.test(trimmed)) {
        warnings.push(`第 ${i + 1} 行：操作指令出现在 section header 之前，已跳过`);
      }
      continue;
    }

    // Body row（在 body 收集状态中）
    if (state === "in-body") {
      const bodyMatch = line.match(BODY_ROW_RE);
      if (bodyMatch !== null) {
        // bodyMatch[1] 可能是 undefined（当行只有 "+"），视为空行
        const bodyLine = bodyMatch[1] ?? "";
        if (currentEdit && "body" in currentEdit) {
          (currentEdit as { body: string[] }).body.push(bodyLine);
        }
        continue;
      }
      // 遇到 bare body（无 + 前缀），自动修复并警告
      if (!SWAP_RE.test(trimmed) && !DEL_RE.test(trimmed) &&
          !INS_PRE_RE.test(trimmed) && !INS_POST_RE.test(trimmed) &&
          !INS_HEAD_RE.test(trimmed) && !INS_TAIL_RE.test(trimmed) &&
          !SECTION_HEADER_RE.test(trimmed) && trimmed !== "") {
        // 自动加 + 前缀（借鉴 omp auto-pipe）
        warnings.push(`第 ${i + 1} 行：bare body row 自动补 + 前缀: "${line.slice(0, 40)}"`);
        if (currentEdit && "body" in currentEdit) {
          (currentEdit as { body: string[] }).body.push(line);
        }
        continue;
      }
      // 否则结束当前 body
      flushEdit();
    }

    // SWAP
    const swapMatch = trimmed.match(SWAP_RE);
    if (swapMatch && swapMatch[1] && swapMatch[2]) {
      flushEdit();
      currentEdit = {
        kind: "swap",
        startLine: parseInt(swapMatch[1], 10),
        endLine: parseInt(swapMatch[2], 10),
        body: [],
      };
      state = "in-body";
      continue;
    }

    // DEL
    const delMatch = trimmed.match(DEL_RE);
    if (delMatch && delMatch[1]) {
      flushEdit();
      const start = parseInt(delMatch[1], 10);
      const end = delMatch[2] ? parseInt(delMatch[2], 10) : start;
      currentEdit = { kind: "delete", startLine: start, endLine: end };
      // DEL 没有 body，直接 flush
      flushEdit();
      continue;
    }

    // INS.PRE
    const insPreMatch = trimmed.match(INS_PRE_RE);
    if (insPreMatch && insPreMatch[1]) {
      flushEdit();
      currentEdit = {
        kind: "insert-before",
        anchorLine: parseInt(insPreMatch[1], 10),
        body: [],
      };
      state = "in-body";
      continue;
    }

    // INS.POST
    const insPostMatch = trimmed.match(INS_POST_RE);
    if (insPostMatch && insPostMatch[1]) {
      flushEdit();
      currentEdit = {
        kind: "insert-after",
        anchorLine: parseInt(insPostMatch[1], 10),
        body: [],
      };
      state = "in-body";
      continue;
    }

    // INS.HEAD
    if (INS_HEAD_RE.test(trimmed)) {
      flushEdit();
      currentEdit = { kind: "insert-head", body: [] };
      state = "in-body";
      continue;
    }

    // INS.TAIL
    if (INS_TAIL_RE.test(trimmed)) {
      flushEdit();
      currentEdit = { kind: "insert-tail", body: [] };
      state = "in-body";
      continue;
    }

    // 未识别的行
    warnings.push(`第 ${i + 1} 行：无法解析，已跳过: "${trimmed.slice(0, 60)}"`);
  }

  flushSection();

  return { sections, warnings };
}

// ── 旧格式解析（保持兼容） ─────────────────────────────────────────────────

const MARKER_HASHLINE = /^<<<hashline:([0-9a-f]{8,64})>>>/;
const MARKER_SEARCH = /^<<<search>>>/;
const MARKER_REPLACE = /^<<<replace>>>/;
const MARKER_END = /^<<<end>>>/;

type LegacyParseState = "idle" | "waiting-search" | "in-search" | "in-replace";

/**
 * 解析旧格式 Hashline 补丁块
 */
export function parseLegacyPatch(llmOutput: string): { blocks: LegacyPatchBlock[]; warnings: string[] } {
  const blocks: LegacyPatchBlock[] = [];
  const warnings: string[] = [];

  const lines = llmOutput.split("\n");
  let state: LegacyParseState = "idle";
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
          state = "waiting-search";
        }
        break;
      }

      case "waiting-search": {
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

  if (state !== "idle" && currentHash) {
    warnings.push(`补丁块 ${currentHash}: 未找到 <<<end>>>，已丢弃`);
  }

  return { blocks, warnings };
}

// ── 自动检测格式 ──────────────────────────────────────────────────────────

export type PatchFormat = "v2" | "legacy";

/**
 * 自动检测补丁格式
 */
export function detectFormat(input: string): PatchFormat {
  // 新格式特征：[PATH#XXXX] header
  if (SECTION_HEADER_RE.test(input.split("\n").find(l => l.trim() !== "") ?? "")) {
    return "v2";
  }
  // 旧格式特征：<<<hashline:
  if (input.includes("<<<hashline:")) {
    return "legacy";
  }
  // 新格式操作指令
  if (/^(SWAP|DEL|INS\.(PRE|POST|HEAD|TAIL))\s/m.test(input)) {
    return "v2";
  }
  return "legacy";
}

/**
 * 统一解析入口：自动检测格式
 */
export function parsePatch(input: string): ParsedPatch & { format: PatchFormat; legacyBlocks?: LegacyPatchBlock[] } {
  const format = detectFormat(input);

  if (format === "v2") {
    const result = parsePatchV2(input);
    return { ...result, format };
  }

  // 旧格式 → 转换为 ParsedPatch 结构（sections 为空，通过 legacyBlocks 传递）
  const legacy = parseLegacyPatch(input);
  return {
    sections: [],
    warnings: legacy.warnings,
    format,
    legacyBlocks: legacy.blocks,
  };
}

// ── 格式化工具 ────────────────────────────────────────────────────────────

/**
 * 生成新格式补丁 prompt 示例
 */
export function buildPatchPromptExample(): string {
  return `
## Hashline 编辑格式

每个文件 section 以 \`[PATH#TAG]\` 开头。TAG 是 4 位大写 hex 快照标识，
从最近的 \`read\`/\`search\` 工具输出中获取。

### 操作

\`SWAP N.=M:\` — 替换第 N 到第 M 行（含）为下方 body 行
\`DEL N.=M\`  — 删除第 N 到第 M 行（含），无 body
\`DEL N\`     — 删除第 N 行
\`INS.PRE N:\`  — 在第 N 行之前插入
\`INS.POST N:\` — 在第 N 行之后插入
\`INS.HEAD:\`   — 在文件开头插入
\`INS.TAIL:\`   — 在文件末尾插入

### Body 行

所有 body 行以 \`+\` 前缀开头，\`+\` 后的内容就是文字原文（空格保留）。
\`+\` 单独一行代表插入空行。

### 示例

\`\`\`
[src/utils.ts#A3F2]
SWAP 5.=8:
+export function newName(x: number) {
+  return x * 2;
+}
+
DEL 12.=14
INS.POST 20:
+// 新增注释
+const extra = true;
\`\`\`

### 规则

- 行号指原始文件行号（不随 hunk 应用而偏移）
- 只触碰需要改变的行，不要扩大范围
- TAG 过期时（文件已变化），停止编辑并重新 \`read\`
- body 行精确缩进到目标深度
`.trim();
}

/**
 * 旧格式 prompt 示例（向后兼容）
 */
export function buildLegacyPatchPromptExample(): string {
  return `
## Hashline 编辑格式（旧版）

\`\`\`
<<<hashline:CHUNK_HASH_HERE>>>
<<<search>>>
// 要被替换的原始代码（精确匹配）
function oldName() {
  return 1;
}
<<<replace>>>
// 替换后的新代码
function newName() {
  return 2;
}
<<<end>>>
\`\`\`
`.trim();
}

/**
 * 格式化旧格式补丁块
 */
export function formatLegacyPatchBlock(block: LegacyPatchBlock): string {
  return [
    `<<<hashline:${block.chunkHash}>>>`,
    `<<<search>>>`,
    block.search,
    `<<<replace>>>`,
    block.replace,
    `<<<end>>>`,
  ].join("\n");
}
