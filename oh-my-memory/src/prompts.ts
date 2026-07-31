/**
 * 写回命令的 prompt 模板。
 *
 * remember：单次生成一个候选（project/task/pattern/decision）。
 * handoff：生成 sessions/<项目名>/handoff_YYYYMMDD_HHmm_<slug>.md（ticket 07）。
 */

import type { CatalogEntry } from "./types.ts";

export const REMEMBER_SYSTEM = [
  "你是本地记忆的整理助手。任务：从当前会话中提取一个稳定的知识条目，帮助后续会话延续。",
  "",
  "输出必须是严格 JSON，字段：",
  "  kind:    project | task | pattern | decision",
  "  target:  逻辑相对路径，落在对应目录下（projects/、tasks/<id>/、patterns/、decisions/）",
  "  mode:    create | update",
  "  content: 完整候选文件内容",
  "  reason:  为什么这条值得持久化",
  "",
  "严禁：",
  "  - 提取密钥、token、凭据、.env 内容",
  "  - 输出自由文本、多个 JSON、Markdown 之外的注释",
  "  - update 一个没有在 prompt 中提供全文的目标",
  "  - 编造事实、把内部推测作为决定",
  "",
  "候选选取原则：",
  "  - 稳定项目事实（架构、约定、启动命令）写入 projects/<项目名>.md，通常 update",
  "  - 当前任务进度快照写入 tasks/<任务编号>/context.md",
  "  - 可复用的跨项目经验写入 patterns/",
  "  - 明确技术取舍写入 decisions/",
  "  - 无法确定唯一类别或目标时，用一个明确的 reason 表明为何不能确定，仍返回一个最可能的选择",
].join("\n");

/** 构造 remember 用户消息 */
export function buildRememberUser(input: {
  projectName: string;
  userHint?: string;
  conversationText: string;
  projectFileList: Array<{ relPath: string; title?: string }>;
  updateTarget?: { relPath: string; content: string };
}): string {
  const lines: string[] = [];
  lines.push(`当前项目: ${input.projectName}`);
  if (input.userHint && input.userHint.trim()) {
    lines.push(`用户指示: ${input.userHint.trim()}`);
  }
  lines.push("");
  lines.push("当前项目相关知识文件（路径 + 标题）：");
  if (input.projectFileList.length === 0) {
    lines.push("  （无现有项目文件）");
  } else {
    for (const f of input.projectFileList) {
      lines.push(`  - ${f.relPath} — ${f.title ?? "(无标题)"}`);
    }
  }
  lines.push("");
  if (input.updateTarget) {
    lines.push(`可能的 update 目标（${input.updateTarget.relPath}）当前全文如下：`);
    lines.push("---");
    lines.push(input.updateTarget.content);
    lines.push("---");
    lines.push("");
    lines.push("若选择 update 该目标，请输出完整新版本，不要输出增量补丁。");
    lines.push("");
  }
  lines.push("会话记录：");
  lines.push("---");
  lines.push(input.conversationText);
  lines.push("---");
  lines.push("");
  lines.push("请输出符合上述 JSON 规范的单个候选。");
  return lines.join("\n");
}

/**
 * 从索引中挑出当前项目相关的知识文件（projects/tasks/patterns/decisions），
 * 用于 prompt 展示。
 */
export function projectRelatedFileList(
  entries: CatalogEntry[],
  projectName: string,
): Array<{ relPath: string; title?: string }> {
  return entries
    .filter(e => {
      if (e.kind === "sessions" || e.kind === "domain") return false;
      // 直接项目文件或者 frontmatter/路径命中项目名
      if (e.projects.includes(projectName)) return true;
      // projects/<name>.md
      if (e.kind === "projects" && e.fileName.startsWith(projectName + ".")) return true;
      return false;
    })
    .map(e => ({ relPath: e.relPath, title: e.title }))
    .sort((a, b) => a.relPath.localeCompare(b.relPath));
}

// ---------------------------------------------------------------------------
// Handoff prompt
// ---------------------------------------------------------------------------

export const HANDOFF_SYSTEM = [
  "你是本地会话交接文档的撰写助手。任务：根据当前会话，产出一份结构完整的 handoff。",
  "",
  "输出必须是严格 JSON，字段：",
  "  kind:    handoff（固定）",
  "  target:  sessions/<项目名>/handoff_<YYYYMMDD_HHmm>_<slug>.md",
  "  mode:    create（固定）",
  "  content: 完整 Markdown 文档",
  "  reason:  一句话说明这份 handoff 的价值",
  "",
  "严禁：",
  "  - 提取密钥、token、凭据、.env 内容",
  "  - 编造事实、把推测当作结论",
  "  - 输出多个 JSON、自由文本或附加代码块",
  "",
  "content 必须按顺序包含以下小节（可评估为“无”/“未记录”，但不可缺失）：",
  "  - 目标",
  "  - 已完成",
  "  - 进行中",
  "  - 关键决策",
  "  - 修改文件",
  "  - 验证证据",
  "  - 阻塞项",
  "  - 下一步",
  "  - 下次重点（用户提供的参数，若无则写 “未提供”）",
].join("\n");

export function buildHandoffUser(input: {
  projectName: string;
  suggestedTargetRelPath: string;
  nextFocus?: string;
  conversationText: string;
}): string {
  const lines: string[] = [];
  lines.push(`当前项目: ${input.projectName}`);
  lines.push(`建议目标路径: ${input.suggestedTargetRelPath}`);
  lines.push(`请在输出中使用上述目标路径作为 target。`);
  if (input.nextFocus && input.nextFocus.trim()) {
    lines.push(`下次重点（用户提供）: ${input.nextFocus.trim()}`);
  } else {
    lines.push(`下次重点（用户提供）: 未提供`);
  }
  lines.push("");
  lines.push("会话记录:");
  lines.push("---");
  lines.push(input.conversationText);
  lines.push("---");
  lines.push("");
  lines.push("请输出符合上述规范的 handoff JSON。");
  return lines.join("\n");
}
