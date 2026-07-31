/**
 * 简单 unified diff 生成器。
 *
 * 用于命令预览，不追求 git 精确格式：
 * - 上下文行前缀 " "
 * - 删除前缀 "-"
 * - 新增前缀 "+"
 * - 头部包含 --- old 和 +++ new
 */

export interface DiffOptions {
  /** 上下文行数 */
  context?: number;
  oldLabel?: string;
  newLabel?: string;
}

export function unifiedDiff(
  oldText: string,
  newText: string,
  opts: DiffOptions = {},
): string {
  const context = opts.context ?? 3;
  const oldLines = oldText === "" ? [] : oldText.split("\n");
  const newLines = newText === "" ? [] : newText.split("\n");

  // 完全一致
  if (oldText === newText) {
    return `--- ${opts.oldLabel ?? "old"}\n+++ ${opts.newLabel ?? "new"}\n（无差异）\n`;
  }

  // 计算最长公共子序列 → hunks（教科书实现，够小规模文档用）
  const lcs = computeLcs(oldLines, newLines);
  const opsAll = walkOps(oldLines, newLines, lcs);
  const hunks = groupHunks(opsAll, context);

  const out: string[] = [];
  out.push(`--- ${opts.oldLabel ?? "old"}`);
  out.push(`+++ ${opts.newLabel ?? "new"}`);
  for (const h of hunks) {
    out.push(`@@ -${h.oldStart},${h.oldLen} +${h.newStart},${h.newLen} @@`);
    for (const op of h.ops) {
      switch (op.kind) {
        case "equal": out.push(" " + op.text); break;
        case "delete": out.push("-" + op.text); break;
        case "insert": out.push("+" + op.text); break;
      }
    }
  }
  return out.join("\n") + "\n";
}

interface Op { kind: "equal" | "delete" | "insert"; text: string }

/** 简单 LCS 表格（O(n*m)），仅适合中小文档 */
function computeLcs(a: string[], b: string[]): number[][] {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i]![j] = dp[i + 1]![j + 1]! + 1;
      else dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  return dp;
}

/** 从 LCS 表走出编辑操作序列 */
function walkOps(a: string[], b: string[], dp: number[][]): Op[] {
  const out: Op[] = [];
  let i = 0, j = 0;
  const n = a.length, m = b.length;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: "equal", text: a[i]! });
      i++; j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      out.push({ kind: "delete", text: a[i]! });
      i++;
    } else {
      out.push({ kind: "insert", text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ kind: "delete", text: a[i++]! });
  while (j < m) out.push({ kind: "insert", text: b[j++]! });
  return out;
}

interface Hunk { oldStart: number; oldLen: number; newStart: number; newLen: number; ops: Op[] }

/** 把连续的差异行合并成 hunks，插入上下文 */
function groupHunks(ops: Op[], context: number): Hunk[] {
  const hunks: Hunk[] = [];
  let oldLine = 1;
  let newLine = 1;
  let cursor = 0;
  while (cursor < ops.length) {
    // 找到第一个变更
    while (cursor < ops.length && ops[cursor]!.kind === "equal") {
      oldLine++; newLine++; cursor++;
    }
    if (cursor >= ops.length) break;
    // 回退 context 个上下文
    const startOld = Math.max(1, oldLine - context);
    const startNew = Math.max(1, newLine - context);
    // 收集本 hunk 的 ops：从 cursor 回退 context 个 equal 开始
    let backCount = 0;
    let back = cursor - 1;
    const preContext: Op[] = [];
    while (back >= 0 && ops[back]!.kind === "equal" && backCount < context) {
      preContext.unshift(ops[back]!);
      back--; backCount++;
    }
    const hunkOps: Op[] = [...preContext];
    // 前进直到收集完变更 + trailing context
    let trailing = 0;
    while (cursor < ops.length) {
      const op = ops[cursor]!;
      if (op.kind === "equal") {
        // 判断后续是否还有变更；简单起见：预读 context 个等号行，如果之后有变更就并入
        let hasNextChange = false;
        for (let k = cursor + 1; k <= cursor + context && k < ops.length; k++) {
          if (ops[k]!.kind !== "equal") { hasNextChange = true; break; }
        }
        if (trailing < context && (hasNextChange || trailing < context)) {
          hunkOps.push(op);
          trailing++;
          cursor++;
          oldLine++; newLine++;
          if (!hasNextChange && trailing >= context) break;
          continue;
        }
        break;
      }
      trailing = 0;
      hunkOps.push(op);
      if (op.kind === "delete") oldLine++;
      else newLine++;
      cursor++;
    }
    const oldLen = hunkOps.filter(o => o.kind !== "insert").length;
    const newLen = hunkOps.filter(o => o.kind !== "delete").length;
    hunks.push({
      oldStart: startOld,
      oldLen: oldLen === 0 ? 0 : oldLen,
      newStart: startNew,
      newLen: newLen === 0 ? 0 : newLen,
      ops: hunkOps,
    });
  }
  return hunks;
}
