/**
 * 简单 frontmatter 解析器。
 *
 * 只支持三种值类型：
 *   1. 纯字符串：`key: value`
 *   2. 内联数组：`key: [a, b, c]`
 *   3. 多行缩进列表：
 *        key:
 *          - a
 *          - b
 *
 * 不支持嵌套对象、多行字符串、YAML 锚点、标量类型标签。
 * 解析失败的字段跳过，不阻塞索引。
 */

export interface ParsedFrontmatter {
  /** 键值对：字符串或数组 */
  data: Record<string, string | string[]>;
  /** frontmatter 原文（不含 --- 分隔符），未命中时为 undefined */
  raw?: string;
  /** frontmatter 结束后的正文起始位置（字符 offset） */
  bodyStart: number;
  /** 每个字段级别的解析警告 */
  warnings: string[];
}

/**
 * 从 markdown 文件全文中提取 frontmatter。
 * 未命中开头 --- 时返回空 data 和 bodyStart=0。
 */
export function parseFrontmatter(content: string): ParsedFrontmatter {
  const warnings: string[] = [];
  if (!content.startsWith("---")) {
    return { data: {}, bodyStart: 0, warnings };
  }
  // 找到结束 ---
  const rest = content.slice(3);
  // 首行必须紧跟换行
  const firstNewline = rest.indexOf("\n");
  if (firstNewline === -1) {
    return { data: {}, bodyStart: 0, warnings: ["frontmatter 起始行后无换行"] };
  }
  // 结束 --- 匹配换行紧跟三个短横
  const endMatch = rest.slice(firstNewline).match(/\n---[ \t]*\r?\n?/);
  if (!endMatch || endMatch.index === undefined) {
    return { data: {}, bodyStart: 0, warnings: ["未找到 frontmatter 结束分隔符"] };
  }
  const raw = rest.slice(firstNewline + 1, firstNewline + endMatch.index);
  const bodyStart = 3 + firstNewline + endMatch.index + endMatch[0].length;
  const data = parseBody(raw, warnings);
  return { data, raw, bodyStart, warnings };
}

function parseBody(raw: string, warnings: string[]): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  const lines = raw.split(/\r?\n/);
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim() || line.trim().startsWith("#")) {
      i++;
      continue;
    }
    // 顶级 key（无缩进）
    const kv = line.match(/^([A-Za-z_][A-Za-z0-9_\-]*)\s*:\s*(.*)$/);
    if (!kv) {
      warnings.push(`跳过无法解析的行: ${line}`);
      i++;
      continue;
    }
    const key = kv[1]!;
    const valuePart = kv[2]!.trim();

    if (valuePart === "") {
      // 多行缩进列表
      const items: string[] = [];
      i++;
      while (i < lines.length) {
        const next = lines[i]!;
        const item = next.match(/^\s+-\s+(.+)$/);
        if (!item) break;
        items.push(stripQuotes(item[1]!.trim()));
        i++;
      }
      out[key] = items;
      continue;
    }

    if (valuePart.startsWith("[") && valuePart.endsWith("]")) {
      const inner = valuePart.slice(1, -1);
      const items = inner
        .split(",")
        .map(s => stripQuotes(s.trim()))
        .filter(s => s.length > 0);
      out[key] = items;
      i++;
      continue;
    }

    // 纯字符串
    out[key] = stripQuotes(valuePart);
    i++;
  }
  return out;
}

function stripQuotes(s: string): string {
  if (s.length >= 2) {
    const first = s.charAt(0);
    const last = s.charAt(s.length - 1);
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return s.slice(1, -1);
    }
  }
  return s;
}
