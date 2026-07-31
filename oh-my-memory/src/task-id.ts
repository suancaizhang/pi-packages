/**
 * 任务编号提取。
 *
 * 按配置 taskIdPatterns 匹配当前提示，返回按出现顺序去重的编号列表。
 * 匹配失败或结果为空时返回空数组，不抛出。
 */

export function extractTaskIds(prompt: string, patterns: string[]): string[] {
  if (!prompt) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of patterns) {
    let re: RegExp;
    try {
      // g 标志用于遍历所有匹配；不带 i，任务编号一般大小写敏感
      re = new RegExp(p, "g");
    } catch {
      continue;
    }
    let m: RegExpExecArray | null;
    while ((m = re.exec(prompt)) !== null) {
      const id = m[0];
      if (!seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
      // 避免零宽匹配死循环
      if (m.index === re.lastIndex) re.lastIndex++;
    }
  }
  return out;
}

/**
 * 判断 CatalogEntry 是否为 PRD：
 * 1. 文件名以 prd 开头（不区分大小写）
 * 2. frontmatter.kind 或 frontmatter.type 为 "prd"
 */
export function isPrdEntry(entry: {
  fileName: string;
  frontmatter: Record<string, string | string[]>;
}): boolean {
  if (/^prd/i.test(entry.fileName)) return true;
  const kind = entry.frontmatter.kind;
  const type = entry.frontmatter.type;
  const check = (v: string | string[] | undefined): boolean => {
    if (Array.isArray(v)) return v.some(s => /^prd$/i.test(s));
    return typeof v === "string" && /^prd$/i.test(v);
  };
  return check(kind) || check(type);
}
