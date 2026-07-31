/**
 * 环境扫描 — 发现 skills、extensions、context files、packages
 *
 * 从扩展入口拆出的独立模块，职责单一。
 */

import { readdirSync, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname, sep, resolve, isAbsolute } from "node:path";

/** 从 cwd 向上查找 AGENTS.md */
export function findContextFiles(cwd: string): string[] {
  const found: string[] = [];
  // 全局 AGENTS.md
  const global = join(homedir(), ".pi", "agent", "AGENTS.md");
  if (existsSync(global)) found.push("~/.pi/agent/AGENTS.md");
  // 项目 AGENTS.md（从 cwd 向上到根）
  let dir = cwd;
  const root = sep === "/" ? "/" : dir.match(/^[A-Za-z]:\\/)![0];
  while (true) {
    const p = join(dir, "AGENTS.md");
    if (existsSync(p) && p !== global) found.push(p);
    const parent = dirname(dir);
    if (parent === dir || parent === root) break;
    dir = parent;
  }
  return found;
}

/** 读取 pi settings.json 中的 packages 列表 */
export function readPiPackages(): string[] {
  try {
    const raw = readFileSync(join(homedir(), ".pi", "agent", "settings.json"), "utf-8");
    const cfg = JSON.parse(raw);
    return cfg.packages ?? [];
  } catch {
    return [];
  }
}

/** 解析包路径：npm:xxx 或本地路径 */
function resolvePackageDir(pkg: string): string | undefined {
  if (pkg.startsWith("npm:")) {
    const name = pkg.slice(4);
    const npmDir = join(homedir(), ".pi", "agent", "npm", "node_modules", name);
    if (existsSync(npmDir)) return npmDir;
    return undefined;
  }
  if (isAbsolute(pkg)) {
    return existsSync(pkg) ? pkg : undefined;
  }
  return undefined;
}

/** 读取 pi 包中的扩展名 */
export function findPackageExtensions(): string[] {
  const names: string[] = [];
  for (const pkg of readPiPackages()) {
    const pkgDir = resolvePackageDir(pkg);
    if (!pkgDir) continue;
    try {
      const pkgJson = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf-8"));
      const extDirs = pkgJson.pi?.extensions;
      if (!extDirs || !Array.isArray(extDirs)) continue;
      for (const rel of extDirs) {
        const absDir = resolve(pkgDir, rel);
        if (!existsSync(absDir)) continue;
        for (const entry of readdirSync(absDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            names.push(entry.name);
          } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".js")) {
            names.push(entry.name.replace(/\.(ts|js)$/, ""));
          }
        }
      }
    } catch {
      // 忽略包读取错误
    }
  }
  return names.sort();
}

/** 读取全局扩展目录 + pi 包扩展 */
export function findGlobalExtensions(): string[] {
  const names: string[] = [];
  // 全局扩展目录
  const dir = join(homedir(), ".pi", "agent", "extensions");
  try {
    for (const f of readdirSync(dir)) {
      if (f.endsWith(".ts") || f.endsWith(".js")) {
        names.push(f.replace(/\.(ts|js)$/, ""));
      }
    }
  } catch {
    // 忽略
  }
  // pi 包扩展
  names.push(...findPackageExtensions());
  return names.sort((a, b) => a.localeCompare(b));
}

/** 读取技能列表 */
export function findSkills(): string[] {
  const skillsDir = join(homedir(), ".pi", "agent", "skills");
  try {
    return readdirSync(skillsDir, { withFileTypes: true })
      .filter((d) => {
        if (d.isDirectory()) return true;
        if (d.isSymbolicLink()) {
          try { return statSync(join(skillsDir, d.name)).isDirectory(); }
          catch { return false; }
        }
        return false;
      })
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}
