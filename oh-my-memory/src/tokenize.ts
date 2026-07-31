/**
 * 词元标准化。
 *
 * 规则（规格 §词元标准化规则）：
 *   1. 全部转小写
 *   2. 按空白、标点、路径符号、常见 Markdown 标记切分
 *   3. camelCase / PascalCase 拆分成独立词
 *   4. 英文高频停用词降权（本模块只做过滤/降权，评分在 retriever）
 *   5. 数字保留
 *   6. CJK 连续字符段 bigram
 *   7. 长度 <=1 的英文 token 过滤
 */

/** 英文停用词（保留但降权，供 retriever 使用） */
export const STOPWORDS: ReadonlySet<string> = new Set([
  "the", "a", "an", "and", "or", "but", "if", "to", "of", "in",
  "on", "for", "with", "is", "are", "was", "were", "be", "as", "by",
]);

/** 判断是否 CJK 字符 */
function isCJK(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||   // CJK Unified
    (cp >= 0x3400 && cp <= 0x4dbf) ||   // Extension A
    (cp >= 0x3040 && cp <= 0x30ff) ||   // Hiragana/Katakana
    (cp >= 0xac00 && cp <= 0xd7af)      // Hangul
  );
}

/** ASCII 字母数字 */
function isAlnum(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x30 && cp <= 0x39) ||   // 0-9
    (cp >= 0x41 && cp <= 0x5a) ||   // A-Z
    (cp >= 0x61 && cp <= 0x7a)      // a-z
  );
}

/** 检测大小写切分点（camelCase / PascalCase） */
function splitCamel(token: string): string[] {
  if (!token) return [];
  // 先在小写→大写边界插入空格；再在连续大写→大写+小写边界处理（如 XMLHttp → XML Http）
  const s = token
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");
  return s.split(" ").filter(Boolean);
}

/**
 * 主入口：把任意文本切成标准化词元数组。
 * 输出全部小写，未去重（去重由调用方决定）。
 */
export function tokenize(text: string): string[] {
  if (!text) return [];
  const out: string[] = [];

  // 1. 先切分成"字段块"：CJK 连续段 / 英文数字连续段 / 其它当分隔
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i]!;
    if (isCJK(ch)) {
      // 收集连续 CJK 段
      let j = i;
      while (j < n && isCJK(text[j]!)) j++;
      const seg = text.slice(i, j);
      // bigram，段长 1 时保留单字
      if (seg.length === 1) {
        out.push(seg);
      } else {
        for (let k = 0; k < seg.length - 1; k++) {
          out.push(seg.slice(k, k + 2));
        }
      }
      i = j;
    } else if (isAlnum(ch)) {
      // 收集连续 ASCII 字母数字段（先不小写化，因为 camelCase 需要大小写信息）
      let j = i;
      while (j < n && isAlnum(text[j]!)) j++;
      const seg = text.slice(i, j);
      // camelCase 拆分
      const parts = splitCamel(seg);
      for (const p of parts) {
        const lower = p.toLowerCase();
        // 过滤长度 <=1 的纯英文 token（数字保留）
        if (/^[a-z]$/.test(lower)) continue;
        out.push(lower);
      }
      i = j;
    } else {
      // 其它字符（标点、空白、路径符号等）作为分隔
      i++;
    }
  }

  return out;
}

/**
 * 唯一化保序：返回去重后按首次出现顺序的数组。
 */
export function uniqTokens(tokens: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tokens) {
    if (!seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}
