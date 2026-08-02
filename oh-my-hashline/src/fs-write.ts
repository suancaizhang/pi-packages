/**
 * oh-my-hashline — 原子文件写入
 *
 * 借鉴 pi-hashline-edit (MIT, github.com/RimuruW/pi-hashline-edit) 的 fs-write.ts。
 *
 * 关键能力：
 * - temp file + rename：写入原子化，中断不会留下半截文件
 * - 保留文件 mode
 * - 手动 symlink 解析（避免通过 symlink 意外覆盖目标之外的文件）
 * - hardlink 检测：nlink > 1 时不 rename，直接原地写以保留 inode 共享
 */

import { randomUUID } from "node:crypto";
import {
  lstat,
  mkdir,
  open,
  readlink,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { dirname, join, parse, resolve, sep } from "node:path";

/**
 * 手动逐段解析路径中的 symlink，返回真实的可写目标路径。
 *
 * 与 fs.realpath 的区别：
 * - 允许尾部路径不存在（用于创建新文件的场景）
 * - 检测 symlink 循环并抛 ELOOP
 * - 只解析 symlink，不做 canonicalize（避免 Windows 大小写归一化差异）
 */
export async function resolveMutationTargetPath(path: string): Promise<string> {
  const absolutePath = resolve(path);
  const { root } = parse(absolutePath);
  const parts = absolutePath
    .slice(root.length)
    .split(sep)
    .filter((part) => part.length > 0);
  const visitedSymlinks = new Set<string>();

  async function resolveFromParts(
    currentPath: string,
    remainingParts: string[],
  ): Promise<string> {
    if (remainingParts.length === 0) {
      return currentPath;
    }

    const [nextPart, ...tail] = remainingParts;
    const candidatePath = join(currentPath, nextPart!);

    try {
      const candidateStats = await lstat(candidatePath);
      if (!candidateStats.isSymbolicLink()) {
        return resolveFromParts(candidatePath, tail);
      }

      if (visitedSymlinks.has(candidatePath)) {
        const error = new Error(
          `Too many symbolic links while resolving ${path}`,
        ) as NodeJS.ErrnoException;
        error.code = "ELOOP";
        throw error;
      }
      visitedSymlinks.add(candidatePath);

      const linkTargetPath = resolve(
        dirname(candidatePath),
        await readlink(candidatePath),
      );
      const targetParts = linkTargetPath
        .slice(parse(linkTargetPath).root.length)
        .split(sep)
        .filter((part) => part.length > 0);
      return resolveFromParts(parse(linkTargetPath).root, [
        ...targetParts,
        ...tail,
      ]);
    } catch (error: unknown) {
      // 中间段不存在直接返回拼接结果（用于新文件创建）
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return join(candidatePath, ...tail);
      }
      throw error;
    }
  }

  return resolveFromParts(root, parts);
}

/**
 * 原子写入文件。
 *
 * 策略：
 * 1. 已解析目标路径（symlink chased）
 * 2. 如果目标是硬链接（nlink > 1）→ 拒绝写入（原子性无法保证）
 * 3. 否则：写临时文件（.tmp-<uuid>）→ chmod 保持原 mode → rename 到目标
 *
 * options.alreadyResolved: 传 true 表示 path 已经过 resolveMutationTargetPath
 * options.allowHardlink: 传 true 允许对 nlink > 1 的文件非原子原地写（调用者承担风险）
 */
export async function writeFileAtomically(
  path: string,
  content: string,
  options?: { alreadyResolved?: true; allowHardlink?: boolean },
): Promise<void> {
  const targetPath = options?.alreadyResolved
    ? path
    : await resolveMutationTargetPath(path);

  let existingStats: Awaited<ReturnType<typeof stat>> | null = null;
  try {
    existingStats = await stat(targetPath);
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
  }

  // 硬链接检测：原子替换与保留 inode 无法同时保证
  if (existingStats && existingStats.nlink > 1) {
    if (!options?.allowHardlink) {
      throw new Error(
        `目标文件 ${targetPath} 有 ${existingStats.nlink} 个硬链接，原子写入无法保证所有链接一致。` +
        `如需非原子原地写，请显式传入 allowHardlink: true`,
      );
    }
    await writeFile(targetPath, content, "utf-8");
    return;
  }

  const dir = dirname(targetPath);
  const tempPath = join(dir, `.tmp-${randomUUID()}`);
  await mkdir(dir, { recursive: true });
  const tempHandle = await open(tempPath, "wx", 0o600);
  let renameSucceeded = false;
  try {
    await tempHandle.writeFile(content, "utf-8");
    if (existingStats) {
      await tempHandle.chmod(existingStats.mode & 0o7777);
    }
    await tempHandle.close();
    await rename(tempPath, targetPath);
    renameSucceeded = true;
  } finally {
    if (!renameSucceeded) {
      try { await tempHandle.close(); } catch {}
      try { await unlink(tempPath); } catch {}
    }
  }
}
