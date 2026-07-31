/**
 * 跨平台剪贴板图像读取
 *
 * 读取顺序：
 *   1. WSL2 / Windows  → PowerShell + System.Windows.Forms.Clipboard
 *   2. Linux (Wayland) → wl-paste --type image/*
 *   3. Linux (X11)     → xclip -t image/*
 *   4. 其他            → 抛错
 *
 * 参考 pi-archimedes/packages/image-paste/src/clipboard.ts 的实现方案，
 * 但精简掉了 native module 分支和 macOS 支持。
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

// ── 常量 ───────────────────────────────────────────────────────────────────

const READ_TIMEOUT_MS = 5000;
const LIST_TYPES_TIMEOUT_MS = 1000;
const MAX_BUFFER_BYTES = 50 * 1024 * 1024;

const SUPPORTED_IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/bmp",
] as const;

// ── 类型 ───────────────────────────────────────────────────────────────────

export interface ClipboardImage {
  bytes: Uint8Array;
  mimeType: string;
}

interface CommandResult {
  ok: boolean;
  stdout: Buffer;
  missingCommand: boolean;
}

interface ClipboardReadResult {
  /** true: 该 reader 通道可用（不管是否读到图）；false: 未安装/环境缺失 */
  available: boolean;
  image: ClipboardImage | null;
}

// ── 环境探测 ───────────────────────────────────────────────────────────────

function isWSL(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.WSL_DISTRO_NAME || env.WSL_INTEROP);
}

function hasGraphicalSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

function isWaylandSession(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.WAYLAND_DISPLAY) || env.XDG_SESSION_TYPE === "wayland";
}

// ── MIME 处理 ──────────────────────────────────────────────────────────────

function normalizeMimeType(mimeType: string): string {
  return mimeType.split(";")[0]?.trim().toLowerCase() ?? mimeType.toLowerCase();
}

/** 从终端返回的 MIME 列表里挑最合适的 —— 按 SUPPORTED_IMAGE_MIME_TYPES 优先级 */
function selectPreferredImageMimeType(mimeTypes: readonly string[]): string | null {
  const normalized = mimeTypes
    .map((m) => m.trim())
    .filter((m) => m.length > 0)
    .map((m) => ({ raw: m, normalized: normalizeMimeType(m) }));

  for (const preferred of SUPPORTED_IMAGE_MIME_TYPES) {
    const match = normalized.find((n) => n.normalized === preferred);
    if (match) return match.raw;
  }

  // 兜底：任何 image/* 都行
  const anyImage = normalized.find((n) => n.normalized.startsWith("image/"));
  return anyImage?.raw ?? null;
}

// ── PowerShell 通道（Windows / WSL2） ──────────────────────────────────────

function encodePowerShell(script: string): string {
  return Buffer.from(script, "utf16le").toString("base64");
}

/**
 * 找到能用的 powershell 可执行文件。
 *
 * WSL 中 PATH 里可能没有 powershell.exe（interop 不会自动注入 Windows PATH），
 * 但绝对路径可以直接通过 /mnt/c/... 调用。
 */
let _powershellPathCache: string | null | undefined;

function resolvePowerShellPath(): string | null {
  if (_powershellPathCache !== undefined) return _powershellPathCache;

  // Windows 上直接用 PATH
  if (process.platform === "win32") {
    _powershellPathCache = "powershell.exe";
    return _powershellPathCache;
  }

  // WSL 优先探测绝对路径
  const candidates = [
    "/mnt/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe",
    "/mnt/c/Program Files/PowerShell/7/pwsh.exe",
  ];
  for (const path of candidates) {
    if (existsSync(path)) {
      _powershellPathCache = path;
      return path;
    }
  }

  // 最后兜底：让 spawn 尝试从 PATH 查找
  _powershellPathCache = "powershell.exe";
  return _powershellPathCache;
}

/** 重置缓存，便于测试或运行时环境变化后重探测 */
export function resetPowerShellPathCache(): void {
  _powershellPathCache = undefined;
}

const POWERSHELL_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

if (-not [System.Windows.Forms.Clipboard]::ContainsImage()) {
  return
}

$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) {
  return
}

$stream = New-Object System.IO.MemoryStream
try {
  $image.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)
  [System.Convert]::ToBase64String($stream.ToArray())
} finally {
  $stream.Dispose()
  $image.Dispose()
}
`;

async function readViaPowerShell(): Promise<ClipboardReadResult> {
  const powershellPath = resolvePowerShellPath();
  if (!powershellPath) {
    return { available: false, image: null };
  }

  return new Promise((resolve) => {
    const child = spawn(
      powershellPath,
      [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-STA",
        "-EncodedCommand",
        encodePowerShell(POWERSHELL_SCRIPT),
      ],
      { windowsHide: true },
    );

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ available: true, image: null });
    }, READ_TIMEOUT_MS);

    let stdout = "";
    let exceededBuffer = false;

    child.stdout?.on("data", (data: Buffer) => {
      if (stdout.length + data.length > MAX_BUFFER_BYTES) {
        exceededBuffer = true;
        return;
      }
      stdout += data.toString("utf8");
    });

    child.on("error", (err: Error) => {
      clearTimeout(timer);
      // ENOENT 表示 powershell.exe 不在 PATH（非 WSL/Windows 环境）
      const missing = "code" in err && (err as NodeJS.ErrnoException).code === "ENOENT";
      resolve({ available: !missing, image: null });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || exceededBuffer) {
        resolve({ available: true, image: null });
        return;
      }

      const base64 = stdout.trim();
      if (!base64) {
        resolve({ available: true, image: null });
        return;
      }

      try {
        const bytes = Buffer.from(base64, "base64");
        if (bytes.length === 0) {
          resolve({ available: true, image: null });
          return;
        }
        resolve({
          available: true,
          image: { bytes: new Uint8Array(bytes), mimeType: "image/png" },
        });
      } catch {
        resolve({ available: true, image: null });
      }
    });
  });
}

// ── Linux 通道：wl-paste / xclip ───────────────────────────────────────────

function runCommand(command: string, args: string[], timeout: number): CommandResult {
  const result = spawnSync(command, args, { timeout, maxBuffer: MAX_BUFFER_BYTES });

  if (result.error) {
    const missing =
      "code" in result.error &&
      (result.error as NodeJS.ErrnoException).code === "ENOENT";
    return { ok: false, stdout: Buffer.alloc(0), missingCommand: missing };
  }

  const stdout = Buffer.isBuffer(result.stdout)
    ? result.stdout
    : Buffer.from(result.stdout ?? "", "utf8");

  return { ok: result.status === 0, stdout, missingCommand: false };
}

function readViaWlPaste(): ClipboardReadResult {
  const listTypes = runCommand("wl-paste", ["--list-types"], LIST_TYPES_TIMEOUT_MS);
  if (listTypes.missingCommand) return { available: false, image: null };
  if (!listTypes.ok) return { available: true, image: null };

  const mimeTypes = listTypes.stdout
    .toString("utf8")
    .split(/\r?\n/)
    .map((m) => m.trim())
    .filter((m) => m.length > 0);

  const selected = selectPreferredImageMimeType(mimeTypes);
  if (!selected) return { available: true, image: null };

  const imageData = runCommand(
    "wl-paste",
    ["--type", selected, "--no-newline"],
    READ_TIMEOUT_MS,
  );

  if (!imageData.ok || imageData.stdout.length === 0) {
    return { available: true, image: null };
  }

  return {
    available: true,
    image: {
      bytes: new Uint8Array(imageData.stdout),
      mimeType: normalizeMimeType(selected),
    },
  };
}

function readViaXclip(): ClipboardReadResult {
  const targets = runCommand(
    "xclip",
    ["-selection", "clipboard", "-t", "TARGETS", "-o"],
    LIST_TYPES_TIMEOUT_MS,
  );

  if (targets.missingCommand) return { available: false, image: null };

  const advertised = targets.ok
    ? targets.stdout
        .toString("utf8")
        .split(/\r?\n/)
        .map((m) => m.trim())
        .filter((m) => m.length > 0)
    : [];

  const preferred = advertised.length > 0 ? selectPreferredImageMimeType(advertised) : null;
  const tryList = preferred ? [preferred, ...SUPPORTED_IMAGE_MIME_TYPES] : [...SUPPORTED_IMAGE_MIME_TYPES];

  for (const mimeType of tryList) {
    const imageData = runCommand(
      "xclip",
      ["-selection", "clipboard", "-t", mimeType, "-o"],
      READ_TIMEOUT_MS,
    );
    if (imageData.ok && imageData.stdout.length > 0) {
      return {
        available: true,
        image: {
          bytes: new Uint8Array(imageData.stdout),
          mimeType: normalizeMimeType(mimeType),
        },
      };
    }
  }

  return { available: true, image: null };
}

// ── 入口 ───────────────────────────────────────────────────────────────────

function getUnavailableMessage(): string {
  if (isWSL()) {
    return "剪贴板读取失败：WSL 中未能通过 powershell.exe 访问 Windows 剪贴板。检查 PATH 是否包含 /mnt/c/Windows/System32/WindowsPowerShell/v1.0/。";
  }
  if (process.platform === "linux") {
    return "剪贴板图像粘贴需要 wl-clipboard（Wayland）或 xclip（X11），且当前需要图形会话（DISPLAY / WAYLAND_DISPLAY）。";
  }
  if (process.platform === "win32") {
    return "Windows 环境下未能启动 powershell.exe。";
  }
  return `暂不支持的平台：${process.platform}`;
}

/**
 * 读取剪贴板图像。
 *
 * 返回 null 表示剪贴板里没有图像但通道可用；
 * 抛错表示所有通道都不可用（环境不支持）。
 */
export async function readClipboardImage(): Promise<ClipboardImage | null> {
  const env = process.env;
  const platform = process.platform;
  const results: ClipboardReadResult[] = [];

  const record = (r: ClipboardReadResult): ClipboardImage | null => {
    results.push(r);
    return r.image;
  };

  // WSL2 / Windows —— PowerShell 主路径
  if (isWSL() || platform === "win32") {
    const img = record(await readViaPowerShell());
    if (img) return img;
  }

  // Linux 原生
  if (platform === "linux" && !isWSL()) {
    if (!hasGraphicalSession(env)) {
      throw new Error(
        "剪贴板图像粘贴需要图形会话，未检测到 DISPLAY 或 WAYLAND_DISPLAY。",
      );
    }

    // Wayland 优先走 wl-paste，X11 优先走 xclip
    const readers = isWaylandSession(env)
      ? [readViaWlPaste, readViaXclip]
      : [readViaXclip, readViaWlPaste];

    for (const reader of readers) {
      const img = record(reader());
      if (img) return img;
    }
  }

  // 有 reader 通道可用但没读到图 → 返回 null
  if (results.some((r) => r.available)) return null;

  // 所有通道都不可用 → 抛错
  throw new Error(getUnavailableMessage());
}
