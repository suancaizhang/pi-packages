/**
 * 工具渲染共享工具函数
 *
 * 借鉴 pi-tool-display 的 render-utils.ts，适配 oh-my-tui 主题系统。
 */

/** 按换行符分割文本 */
export function splitLines(text: string): string[] {
  if (!text) return [];
  return text.replace(/\r\n/g, "\n").split("\n");
}

/** 统计非空行数 */
export function countNonEmptyLines(lines: string[]): number {
  return lines.filter((line) => line.trim().length > 0).length;
}

/** 复数化 */
export function pluralize(count: number, singular: string, plural?: string): string {
  return count === 1 ? singular : (plural ?? singular + "s");
}

/** 截取前 N 行，返回 shown 和 remaining */
export function previewLines(
  lines: string[],
  maxLines: number,
): { shown: string[]; remaining: number } {
  if (lines.length <= maxLines) {
    return { shown: lines, remaining: 0 };
  }
  return {
    shown: lines.slice(0, maxLines),
    remaining: lines.length - maxLines,
  };
}

/** 压缩连续空行（最多保留 1 行） */
export function compactEmptyLines(lines: string[]): string[] {
  const result: string[] = [];
  let prevEmpty = false;
  for (const line of lines) {
    const isEmpty = line.trim().length === 0;
    if (isEmpty && prevEmpty) continue;
    result.push(line);
    prevEmpty = isEmpty;
  }
  return result;
}

/** 路径缩短：~/a/b/c/d/e.ts → …/c/d/e.ts */
export function shortenPath(filePath: string, maxSegments = 3): string {
  const home = process.env.HOME ?? process.env.USERPROFILE ?? "";
  let work = filePath;
  if (home && filePath.startsWith(home)) {
    work = "~" + filePath.slice(home.length);
  }
  const sep = work.includes("/") ? "/" : "\\";
  const segments = work.split(sep).filter((s) => s.length > 0);
  if (segments.length <= maxSegments) return work;
  const tail = segments.slice(-maxSegments).join(sep);
  return `…${sep}${tail}`;
}

/** 判断是否是静默命令（无输出是正常的） */
const QUIET_COMMANDS = new Set([
  "mkdir", "cp", "mv", "rm", "touch", "chmod", "chown",
  "ln", "cd", "export", "unset", "source",
]);

export function isLikelyQuietCommand(command: string | undefined): boolean {
  if (!command) return false;
  const firstWord = command.trim().split(/\s+/)[0] ?? "";
  return QUIET_COMMANDS.has(firstWord);
}

/**
 * 清洗 ANSI 转义码中的背景色序列，防止工具输出的 ANSI 码与主题色冲突。
 * 只保留前景色和文本样式（bold/italic/underline）。
 */
export function sanitizeAnsiForThemedOutput(text: string): string {
  // 移除背景色设置序列（40-49, 100-107, 48;5;N, 48;2;R;G;B）
  return text.replace(/\x1b\[([0-9;]*)m/g, (match, params: string) => {
    if (!params) return match;
    const parts = params.split(";").map(Number);
    const filtered = parts.filter((p) => {
      // 移除背景色相关的参数
      if (p >= 40 && p <= 49) return false;
      if (p >= 100 && p <= 107) return false;
      return true;
    });
    // 处理 48;5;N 和 48;2;R;G;B 格式
    const cleanParts: number[] = [];
    for (let i = 0; i < filtered.length; i++) {
      if (filtered[i] === 48) {
        // 跳过 48;5;N 或 48;2;R;G;B
        if (filtered[i + 1] === 5) { i += 2; continue; }
        if (filtered[i + 1] === 2) { i += 4; continue; }
      }
      cleanParts.push(filtered[i]!);
    }
    if (cleanParts.length === 0) return "";
    return `\x1b[${cleanParts.join(";")}m`;
  });
}

/**
 * 从工具结果中提取文本输出
 */
export function extractTextOutput(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const r = result as Record<string, unknown>;

  // Pi 工具结果格式：{ content: [{ type: "text", text: "..." }] }
  if (Array.isArray(r.content)) {
    const texts: string[] = [];
    for (const block of r.content) {
      if (
        typeof block === "object" && block !== null &&
        (block as Record<string, unknown>).type === "text" &&
        typeof (block as Record<string, unknown>).text === "string"
      ) {
        texts.push((block as Record<string, unknown>).text as string);
      }
    }
    return texts.join("\n");
  }

  // 简单文本
  if (typeof r.text === "string") return r.text;
  if (typeof r.output === "string") return r.output;
  return "";
}

/**
 * 从工具结果中提取 details 对象
 */
export function extractDetails(result: unknown): Record<string, unknown> | undefined {
  if (!result || typeof result !== "object") return undefined;
  const r = result as Record<string, unknown>;
  if (r.details && typeof r.details === "object") {
    return r.details as Record<string, unknown>;
  }
  return undefined;
}
