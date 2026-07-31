/**
 * catalog 构建测试。
 */

import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCatalog, groupByKind } from "./catalog.ts";
import { getDefaultConfig } from "./config.ts";

function makeTmp(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "omm-cat-"));
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function setupKnowledge(root: string): void {
  mkdirSync(join(root, "projects"), { recursive: true });
  mkdirSync(join(root, "tasks", "SCRM-1234"), { recursive: true });
  mkdirSync(join(root, "patterns"), { recursive: true });
  mkdirSync(join(root, "decisions"), { recursive: true });
  mkdirSync(join(root, "domain"), { recursive: true });
  mkdirSync(join(root, "sessions", "alpha"), { recursive: true });
}

test("扫描配置目录下的 Markdown 文件", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    writeFileSync(join(t.dir, "projects", "alpha.md"), "# Alpha\n\ncontent\n");
    writeFileSync(join(t.dir, "patterns", "mf-runtime.md"), "# MF Runtime\n\n模块联邦\n");
    writeFileSync(join(t.dir, "decisions", "adopt-x.md"), "# Adopt X\n");
    writeFileSync(join(t.dir, "domain", "wechat.md"), "# WeChat\n");
    writeFileSync(join(t.dir, "tasks", "SCRM-1234", "context.md"), "# Task\n");
    writeFileSync(join(t.dir, "sessions", "alpha", "handoff_20250101_0900_x.md"), "# H\n");
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    const grouped = groupByKind(catalog);
    assert.equal(grouped.projects.length, 1);
    assert.equal(grouped.patterns.length, 1);
    assert.equal(grouped.decisions.length, 1);
    assert.equal(grouped.domain.length, 1);
    assert.equal(grouped.tasks.length, 1);
    assert.equal(grouped.sessions.length, 1);
  } finally {
    t.cleanup();
  }
});

test("从 frontmatter 与路径提取项目与任务", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    writeFileSync(join(t.dir, "projects", "beta.md"), "# Beta\n");
    writeFileSync(
      join(t.dir, "patterns", "shared.md"),
      "---\nproject: beta\nrelated_projects: [gamma, delta]\n---\n# Shared\n",
    );
    writeFileSync(
      join(t.dir, "tasks", "SCRM-1234", "context.md"),
      "---\ntask: SCRM-1234\n---\n# Ctx\n",
    );
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    const projFile = catalog.entries.find(e => e.relPath === "projects/beta.md")!;
    assert.ok(projFile.projects.includes("beta"));

    const shared = catalog.entries.find(e => e.relPath === "patterns/shared.md")!;
    assert.deepEqual(shared.projects.sort(), ["beta", "delta", "gamma"]);

    const task = catalog.entries.find(e => e.relPath === "tasks/SCRM-1234/context.md")!;
    assert.ok(task.taskIds.includes("SCRM-1234"));
  } finally {
    t.cleanup();
  }
});

test("一级标题正确提取", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    writeFileSync(join(t.dir, "projects", "a.md"), "# 项目 A\n正文\n");
    writeFileSync(join(t.dir, "projects", "b.md"), "content only\n");
    writeFileSync(join(t.dir, "projects", "c.md"), "---\nfoo: bar\n---\n\n# 有 frontmatter\n");
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    const a = catalog.entries.find(e => e.relPath === "projects/a.md")!;
    const b = catalog.entries.find(e => e.relPath === "projects/b.md")!;
    const c = catalog.entries.find(e => e.relPath === "projects/c.md")!;
    assert.equal(a.title, "项目 A");
    assert.equal(b.title, undefined);
    assert.equal(c.title, "有 frontmatter");
  } finally {
    t.cleanup();
  }
});

test("隐藏目录与文件被排除", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    mkdirSync(join(t.dir, "patterns", ".trash"), { recursive: true });
    writeFileSync(join(t.dir, "patterns", ".hidden.md"), "# hidden\n");
    writeFileSync(join(t.dir, "patterns", ".trash", "old.md"), "# old\n");
    writeFileSync(join(t.dir, "patterns", "visible.md"), "# visible\n");
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    const paths = catalog.entries.map(e => e.relPath).sort();
    assert.deepEqual(paths, ["patterns/visible.md"]);
  } finally {
    t.cleanup();
  }
});

test("非 Markdown 文件被排除", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    writeFileSync(join(t.dir, "patterns", "note.md"), "# ok\n");
    writeFileSync(join(t.dir, "patterns", "image.png"), "binary");
    writeFileSync(join(t.dir, "patterns", "notes.txt"), "text");
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    assert.equal(catalog.entries.length, 1);
    assert.equal(catalog.entries[0]?.relPath, "patterns/note.md");
  } finally {
    t.cleanup();
  }
});

test("符号链接跳过（避免越界）", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    const outsider = join(t.dir, "outside.md");
    writeFileSync(outsider, "# outsider\n");
    writeFileSync(join(t.dir, "patterns", "real.md"), "# real\n");
    symlinkSync(outsider, join(t.dir, "patterns", "sym.md"));
    const catalog = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
    });
    const paths = catalog.entries.map(e => e.relPath).sort();
    assert.deepEqual(paths, ["patterns/real.md"]);
  } finally {
    t.cleanup();
  }
});

test("多知识库根同 relPath 时高优先级覆盖", () => {
  const t = makeTmp();
  try {
    const low = join(t.dir, "low");
    const high = join(t.dir, "high");
    setupKnowledge(low);
    setupKnowledge(high);
    writeFileSync(join(low, "patterns", "same.md"), "# low\n");
    writeFileSync(join(high, "patterns", "same.md"), "# high\n");
    const catalog = buildCatalog({
      knowledgeRoots: [low, high], // low → high 顺序
      config: getDefaultConfig(),
    });
    const same = catalog.entries.filter(e => e.relPath === "patterns/same.md");
    assert.equal(same.length, 1);
    // 高优先级覆盖：应该是 high 里的
    assert.ok(same[0]!.absPath.includes("/high/"));
    assert.ok(catalog.diagnostics.some(d => /被高优先级根覆盖/.test(d.message)));
  } finally {
    t.cleanup();
  }
});

test("增量构建：版本未变复用旧条目", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    const p = join(t.dir, "patterns", "n.md");
    writeFileSync(p, "# N\n");
    const c1 = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const e1 = c1.entries.find(e => e.relPath === "patterns/n.md")!;

    // 二次构建，文件未变
    const c2 = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
      previous: c1,
    });
    const e2 = c2.entries.find(e => e.relPath === "patterns/n.md")!;
    // 应该是同一对象（object identity）
    assert.equal(e2, e1);
  } finally {
    t.cleanup();
  }
});

test("增量构建：文件修改后重新解析", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    const p = join(t.dir, "patterns", "n.md");
    writeFileSync(p, "# Old\n");
    const c1 = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    const e1 = c1.entries.find(e => e.relPath === "patterns/n.md")!;

    // 修改文件并推进 mtime
    writeFileSync(p, "# New Title\n\nnew content\n");
    const future = new Date(Date.now() + 5_000);
    utimesSync(p, future, future);

    const c2 = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
      previous: c1,
    });
    const e2 = c2.entries.find(e => e.relPath === "patterns/n.md")!;
    assert.notEqual(e2, e1);
    assert.equal(e2.title, "New Title");
    assert.notEqual(e2.version, e1.version);
  } finally {
    t.cleanup();
  }
});

test("增量构建：文件删除后不再出现", () => {
  const t = makeTmp();
  try {
    setupKnowledge(t.dir);
    const p = join(t.dir, "patterns", "n.md");
    writeFileSync(p, "# N\n");
    const c1 = buildCatalog({ knowledgeRoots: [t.dir], config: getDefaultConfig() });
    assert.equal(c1.entries.length, 1);

    rmSync(p);

    const c2 = buildCatalog({
      knowledgeRoots: [t.dir],
      config: getDefaultConfig(),
      previous: c1,
    });
    assert.equal(c2.entries.length, 0);
  } finally {
    t.cleanup();
  }
});
