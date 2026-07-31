/**
 * 检索测试（ticket 04）。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";
import { retrieve } from "./retriever.ts";
import type { MemoryConfig } from "./types.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-ret-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function setupDirs(root: string): void {
  for (const k of ["projects", "tasks", "patterns", "decisions", "domain", "sessions"]) {
    mkdirSync(join(root, k), { recursive: true });
  }
}

function baseConfig(overrides: Partial<MemoryConfig> = {}): MemoryConfig {
  return { ...getDefaultConfig(), ...overrides };
}

test("任务编号精确命中获得最高分", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "patterns", "task-hit.md"),
      "---\ntask: SCRM-1234\n---\n# Related to SCRM-1234\n");
    writeFileSync(join(t.dir, "patterns", "no-task.md"),
      "# Something unrelated\n\nSCRM-1234 mentioned in body\n");
    // 注：no-task.md 的 SCRM-1234 只在正文，taskIds 集合空
    // task-hit.md 的 SCRM-1234 在 frontmatter，taskIds 集合有
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "看下 SCRM-1234", projectName: "alpha", taskIds: ["SCRM-1234"] },
    });
    assert.ok(r.length >= 1);
    assert.equal(r[0]?.entry.relPath, "patterns/task-hit.md");
  } finally {
    t.cleanup();
  }
});

test("项目匹配高于普通正文词重合", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    // 有项目匹配、只有极少正文重合
    writeFileSync(join(t.dir, "patterns", "proj-hit.md"),
      "---\nproject: alpha\n---\n# Alpha pattern\n");
    // 无项目、但正文有 3 个查询词
    writeFileSync(join(t.dir, "patterns", "body-hit.md"),
      "# 无关\n\nreact typescript webpack tokens\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "react typescript webpack tokens", projectName: "alpha", taskIds: [] },
    });
    assert.equal(r[0]?.entry.relPath, "patterns/proj-hit.md");
  } finally {
    t.cleanup();
  }
});

test("文件名/标题命中排在正文命中前", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "patterns", "auth.md"),
      "# Auth\n\n身份验证...\n");
    writeFileSync(join(t.dir, "patterns", "misc.md"),
      "# Random Notes\n\nauth 出现在正文\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "auth 相关", projectName: "x", taskIds: [] },
    });
    assert.equal(r[0]?.entry.relPath, "patterns/auth.md");
  } finally {
    t.cleanup();
  }
});

test("sessions 不参与普通检索", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    mkdirSync(join(t.dir, "sessions", "alpha"), { recursive: true });
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_x.md"),
      "# Handoff\n\nreact typescript\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "react typescript", projectName: "alpha", taskIds: [] },
    });
    // sessions 应该被过滤
    assert.equal(r.length, 0);
  } finally {
    t.cleanup();
  }
});

test("mtime 不覆盖内容相关性", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    // A：新但完全无关
    const a = join(t.dir, "patterns", "new-noise.md");
    writeFileSync(a, "# Noise\n\nblah blah\n");
    // B：旧但极强内容相关
    const b = join(t.dir, "patterns", "old-relevant.md");
    writeFileSync(b, "# React Runtime\n\nreact runtime react runtime\n");
    // A 更新（now），B 是 1 年前
    const yearAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    utimesSync(b, yearAgo, yearAgo);
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "react runtime", projectName: "x", taskIds: [] },
    });
    assert.equal(r[0]?.entry.relPath, "patterns/old-relevant.md");
  } finally {
    t.cleanup();
  }
});

test("低于最低分数阈值的候选被丢弃", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "patterns", "nothing.md"), "# nothing here\n\njust some words\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "kubernetes prometheus grafana", projectName: "x", taskIds: [] },
    });
    assert.equal(r.length, 0);
  } finally {
    t.cleanup();
  }
});

test("maxRelatedFiles 限制返回数量", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    for (let i = 0; i < 8; i++) {
      writeFileSync(
        join(t.dir, "patterns", `p-${i}.md`),
        `# React pattern ${i}\n\nreact react react\n`,
      );
    }
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig({ limits: { ...getDefaultConfig().limits, maxRelatedFiles: 3 } }),
      query: { prompt: "react", projectName: "x", taskIds: [] },
    });
    assert.equal(r.length, 3);
  } finally {
    t.cleanup();
  }
});

test("同分时按标题命中数与相对路径稳定排序", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    // 三个文件都命中"auth"一次：文件名 vs 标题 vs 正文
    writeFileSync(join(t.dir, "patterns", "auth-name.md"),
      "# 无关标题\n\n谈论认证\n");
    writeFileSync(join(t.dir, "patterns", "b-body.md"),
      "# 完全无关的标题\n\nauth 出现在正文\n");
    writeFileSync(join(t.dir, "patterns", "c-title.md"),
      "# Auth deep dive\n\n略\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "auth", projectName: "x", taskIds: [] },
    });
    const relPaths = r.map(x => x.entry.relPath);
    // c-title.md（标题命中，titleName +5）和 auth-name.md（文件名命中，titleName +5）
    // 之间因为分数一致 → 按标题命中数、然后按 relPath 字典序
    // b-body.md 只在正文命中（+1），分数最低
    assert.ok(relPaths.indexOf("patterns/b-body.md") > relPaths.indexOf("patterns/auth-name.md"));
    assert.ok(relPaths.indexOf("patterns/b-body.md") > relPaths.indexOf("patterns/c-title.md"));
  } finally {
    t.cleanup();
  }
});

test("停用词命中降权", () => {
  const t = makeTmp();
  try {
    setupDirs(t.dir);
    writeFileSync(join(t.dir, "patterns", "stop.md"),
      "# 无关\n\nthe of and to in on for the of the\n");
    writeFileSync(join(t.dir, "patterns", "real.md"),
      "# React Runtime\n\nreact runtime\n");
    const cat = buildCatalog({ knowledgeRoots: [t.dir], config: baseConfig() });
    const r = retrieve({
      entries: cat.entries,
      config: baseConfig(),
      query: { prompt: "the of and react runtime", projectName: "x", taskIds: [] },
    });
    assert.equal(r[0]?.entry.relPath, "patterns/real.md");
  } finally {
    t.cleanup();
  }
});
