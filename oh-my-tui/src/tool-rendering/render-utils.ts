/**
 * 工具渲染共享工具函数
 *
 * 借鉴 pi-tool-display 的 render-utils.ts，适配 oh-my-tui 主题系统。
 */

// ── spinner + timing (供 bash 等长时长工具使用) ────────────────────────

const SPINNER_FRAME = "⠋";


// 调试日志 (环境变量 OMT_DEBUG=1 时写到 /tmp/omt-timing.log)
const DEBUG = process.env.OMT_DEBUG === "1";
let debugStream: any = undefined;
function debugLog(msg: string): void {
  if (!DEBUG) return;
  try {
    if (debugStream === undefined) {
      // 使用 createWriteStream 避免每次同步打开文件
      const fs = require("node:fs");
      debugStream = fs.createWriteStream("/tmp/omt-timing.log", { flags: "a" });
    }
    debugStream.write(`${new Date().toISOString()} ${msg}\n`);
  } catch {}
}

/** timing state 存入 ctx.state 里的结构，仅供内部使用 */
interface TimingState {
  /** 工具开始时间，用于完成后计算总耗时 */
  startedAt: number;
  /** 保留首帧，运行中不再通过定时器推进动画 */
  frameIndex: number;
  /** 固化后的总耗时，renderResult 中写入 */
  finalMs?: number;
}

/** 估算 ctx.state 中的 timing 字段（类型弱，安全获取）*/
function getTiming(ctx: { state: Record<string, unknown> }): TimingState | undefined {
  const t = ctx.state["__timing"];
  return t as TimingState | undefined;
}
function setTiming(ctx: { state: Record<string, unknown> }, t: TimingState): void {
  ctx.state["__timing"] = t;
}

/**
 * 启动工具计时。运行中保持静态首帧，避免长会话里为动画持续触发 TUI 重绘。
 */
export function startTiming(ctx: {
  state: Record<string, unknown>;
}): void {
  let timing = getTiming(ctx);
  if (timing === undefined) {
    timing = { startedAt: Date.now(), frameIndex: 0 };
    setTiming(ctx, timing);
    debugLog("startTiming: new static timing");
    return;
  }
  debugLog(`startTiming: existing static timing (finalMs=${timing.finalMs})`);
}

/**
 * 轻量计时：仅记录 startedAt，不启动 spinner tick。
 * 适用于 read / ls / grep / find / edit / write 等短时内完成的工具，
 * 避免小于 300ms 的闪帧干扰。
 */
export function markStart(ctx: { state: Record<string, unknown> }): void {
  if (getTiming(ctx) !== undefined) return;
  setTiming(ctx, { startedAt: Date.now(), frameIndex: 0 });
}

/**
 * 停止计时，在 renderResult 中调用并固化总耗时。
 * 如果从未启动 (renderCall 未被调用，罕见)，也写入一个 0ms。
 */
export function stopTiming(ctx: { state: Record<string, unknown> }): number {
  let t = getTiming(ctx);
  if (t === undefined) {
    t = { startedAt: Date.now(), frameIndex: 0, finalMs: 0 };
    setTiming(ctx, t);
    return 0;
  }
  if (t.finalMs === undefined) {
    t.finalMs = Date.now() - t.startedAt;
  }
  return t.finalMs;
}

/** 当前静态 spinner 字符（运行时不触发动画重绘） */
export function currentSpinnerFrame(_ctx: { state: Record<string, unknown> }): string {
  return SPINNER_FRAME;
}

/** 当前 elapsed 毫秒。finalMs 存在时返回它，否则返回 now - startedAt */
export function currentElapsedMs(ctx: { state: Record<string, unknown> }): number {
  const t = getTiming(ctx);
  if (t === undefined) return 0;
  return t.finalMs ?? Date.now() - t.startedAt;
}

/**
 * 格式化 duration：<1s 显示 ms，其余保留1位小数 s
 */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/**
 * 循时低于阈值时返回空串，否则返回 themed duration tag：" (1.2s)"。
 * 预默阈值 300ms，避免小于 0.3s 的快速命令多余显示。
 *
 * 使用 fg 回调的方式保持与 Theme 解耦（尽管实际仅接受 ColorToken 枚举值）。
 * 因为调用站都传入确定的 token 字面量，类型开口为 `string` 以方便内部预设值。
 */
export function formatDurationTag(
  ms: number | undefined,
  fg: (token: any, text: string) => string,
  color: string = "textMuted",
  minMs = 300,
): string {
  if (ms === undefined || ms < minMs) return "";
  return fg(color, ` (${formatDuration(ms)})`);
}

// ── 基础字符串处理 ─────────────────────────────────────────────────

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
