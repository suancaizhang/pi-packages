/**
 * 会话序列化：把当前 session 分支扁平化成 [role] content 逐条文本。
 *
 * 通过 ctx.sessionManager.buildContextEntries() 获取有效分支
 * （包括 compaction summary + firstKeptEntryId 之后的消息）。
 *
 * - 工具输出截断到 TOOL_OUTPUT_MAX 字符
 * - 序列化总量不超过 TOTAL_MAX（默认 40000）
 * - 超出总量时保留最近内容（从后往前）
 */

/** 单条工具输出最大字符数 */
export const TOOL_OUTPUT_MAX = 2000;
/** 序列化总字符默认上限 */
export const DEFAULT_TOTAL_MAX = 40000;

/**
 * 通用条目形态：兼容 Pi Session Entry。
 * 只使用最小必要字段，便于测试无需构造完整 pi 上下文。
 */
export interface AnyEntry {
  type: "message" | "compaction" | "custom" | "custom_message";
  customType?: string;
  message?: {
    role: "user" | "assistant" | "toolResult" | string;
    content?: unknown;
    toolName?: string;
    toolInput?: unknown;
  };
  summary?: string;
  content?: string;
}

export interface SerializeOptions {
  totalMax?: number;
}

/**
 * 把会话分支序列化为纯文本。
 *
 * 输入可以直接是 `ctx.sessionManager.buildContextEntries()` 的返回值。
 */
export function serializeSession(entries: AnyEntry[], opts: SerializeOptions = {}): string {
  const totalMax = opts.totalMax ?? DEFAULT_TOTAL_MAX;
  const chunks: string[] = [];
  for (const entry of entries) {
    const line = serializeEntry(entry);
    if (line) chunks.push(line);
  }
  return keepTail(chunks.join("\n"), totalMax);
}

/** 序列化单个条目为一行/多行文本，失败或跳过返回空 */
function serializeEntry(entry: AnyEntry): string {
  switch (entry.type) {
    case "compaction":
      return `[compaction]\n${entry.summary ?? ""}\n`;
    case "custom_message":
      // 只把 oh-my-memory 之外的自定义消息保留到序列化中，避免注入的记忆污染写回
      if (entry.customType === "oh-my-memory") return "";
      return `[${entry.customType ?? "custom"}]\n${entry.content ?? ""}\n`;
    case "custom":
      return ""; // custom entry 不在 LLM 上下文中
    case "message":
      break;
    default:
      return "";
  }
  const msg = entry.message;
  if (!msg) return "";
  const role = msg.role;
  const parts = coerceParts(msg.content);
  if (role === "toolResult") {
    const text = parts.join("").trim();
    return `[tool:${msg.toolName ?? "?"}] ${truncate(text, TOOL_OUTPUT_MAX)}`;
  }
  const text = parts.join("").trim();
  if (!text) return "";
  return `[${role}] ${text}`;
}

/** 把 message.content（可能是字符串或数组）转成字符串片段 */
function coerceParts(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (Array.isArray(content)) {
    const out: string[] = [];
    for (const part of content) {
      if (typeof part === "string") {
        out.push(part);
        continue;
      }
      if (part && typeof part === "object") {
        const p = part as { type?: string; text?: unknown };
        if (p.type === "text" && typeof p.text === "string") {
          out.push(p.text);
        }
      }
    }
    return out;
  }
  return [];
}

function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return s.slice(0, max) + `\n… [truncated to ${max} chars]`;
}

function keepTail(s: string, max: number): string {
  if (s.length <= max) return s;
  return `[truncated head, kept last ${max} chars]\n` + s.slice(-max);
}
