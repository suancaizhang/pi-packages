/**
 * oh-my-paste — pi 扩展入口
 *
 * 快捷键：Ctrl+V / Alt+V / Ctrl+Alt+V
 *   （需要在 ~/.pi/agent/keybindings.json 里清空 pi 内建的
 *    `"app.clipboard.pasteImage": []` 才能让 Ctrl+V 命中我们）
 *
 * 提交时走 pi 官方图像路径：
 *   编辑框: "分析这个 [Image #1] 里的按钮"
 *   → on("input") 拦截 → 展开为 "分析这个 the image at /tmp/pi-omp-xxx.png 里的按钮"
 *   → 模型自然会 read 那个路径
 *
 * 临时文件生命周期：
 *   - session_start   → 清理 > 24h 旧文件（自愈崩溃残留）
 *   - Alt+V 触发      → 写入新文件
 *   - session_shutdown → 删除本 session 生成的所有文件
 */

import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { KeyId } from "@earendil-works/pi-tui";

import { readClipboardImage } from "../../src/clipboard.ts";
import {
  createQueue,
  enqueueImage,
  expandMarkersInText,
  resetQueue,
  textHasAnyMarker,
  type ImageQueue,
} from "../../src/markers.ts";
import { registerImagePreview, sendPreviewMessage } from "../../src/preview.ts";
import { cleanupStaleFiles, unlinkTempImage } from "../../src/tmpfile.ts";
import type { PendingImage } from "../../src/types.ts";

// ── 常量 ───────────────────────────────────────────────────────────────────

/** 单张图像最大 20 MB —— 超出直接拒绝，避免撑爆上下文 */
const MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024;

// ── 会话级状态 ─────────────────────────────────────────────────────────────

let _ctx: ExtensionContext | null = null;
let _queue: ImageQueue | null = null;
/** 防止用户连按快捷键时并发读剪贴板 */
let _pasting = false;
/**
 * 本 session 写过的所有临时文件路径 —— session_shutdown 时统一删除。
 * 提交后不立即删（模型可能后续再看），只在 shutdown 时清。
 */
const _sessionFiles = new Set<string>();

// ── 快捷键 ─────────────────────────────────────────────────────────────────

function getPasteShortcuts(): KeyId[] {
  // Windows Terminal 会拦截 Ctrl+V 做纯文本粘贴，只有 WSL/Linux/macOS 生效
  // 需要用户在 keybindings.json 里清空 pi 内建 app.clipboard.pasteImage 才能捕获 Ctrl+V
  if (process.platform === "win32") {
    return ["alt+v", "ctrl+alt+v"] as KeyId[];
  }
  return ["ctrl+v", "alt+v", "ctrl+alt+v"] as KeyId[];
}

// ── 主注册函数 ─────────────────────────────────────────────────────────────

export default function (pi: ExtensionAPI): void {
  registerImagePreview(pi);

  // ── 粘贴处理器 ──────────────────────────────────────────────────────────

  const pasteImage = async (): Promise<void> => {
    if (_pasting) return;
    if (!_ctx || !_queue || !_ctx.hasUI) return;

    _pasting = true;
    try {
      const image = await readClipboardImage();
      if (!image) {
        _ctx.ui.notify("剪贴板中没有找到图像。", "warning");
        return;
      }
      if (image.bytes.length > MAX_FILE_SIZE_BYTES) {
        const mb = (image.bytes.length / 1024 / 1024).toFixed(1);
        _ctx.ui.notify(`图像过大（${mb}MB > 20MB），已拒绝。`, "warning");
        return;
      }

      const { marker, pending } = enqueueImage(_queue, image, _ctx);
      _sessionFiles.add(pending.filePath);

      const sizeKB = (image.bytes.length / 1024).toFixed(1);
      _ctx.ui.notify(
        `已附加 ${marker.text.trim()}（${sizeKB}KB，${image.mimeType}）`,
        "info",
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : "未知错误";
      _ctx.ui.notify(`粘贴失败：${msg}`, "warning");
    } finally {
      _pasting = false;
    }
  };

  for (const shortcut of getPasteShortcuts()) {
    pi.registerShortcut(shortcut, {
      description: "将剪贴板图像写入临时文件并附加占位符到当前草稿",
      handler: pasteImage,
    });
  }

  // ── 输入拦截：把 marker 展开为文件路径引导语 ──────────────────────────

  pi.on("input", async (event) => {
    if (event.source === "extension") return { action: "continue" as const };
    if (!_queue || !_queue.markers.length || !_ctx) {
      return { action: "continue" as const };
    }

    if (!textHasAnyMarker(_queue, event.text)) {
      // 用户手动删光了占位符 → 视作放弃
      // 注：这时不删 tmp 文件，让 session_shutdown 统一清（避免误删可能还想引用的文件）
      resetQueue(_queue);
      return { action: "continue" as const };
    }

    const { transformed, attached } = expandMarkersInText(_queue, event.text);

    // 清空 queue —— 这条消息用过的 marker 不再让下一条消息复用序号
    resetQueue(_queue);

    if (attached.length === 0) {
      return { action: "continue" as const };
    }

    try {
      sendPreviewMessage(pi, attached);
    } catch {
      /* silent */
    }

    return {
      action: "transform" as const,
      text: transformed,
      // 不再传 images —— provider 层不透明处理 ImageContent，改走 read 工具官方路径
      images: event.images,
    };
  });

  // ── 会话生命周期 ────────────────────────────────────────────────────────

  pi.on("session_start", (_event, ctx: ExtensionContext) => {
    _ctx = ctx;
    _queue = createQueue();
    _sessionFiles.clear();
    // 启动时清理 > 24h 旧文件（自愈崩溃残留）
    try {
      cleanupStaleFiles();
    } catch {
      /* silent */
    }
  });

  pi.on("session_shutdown", () => {
    // 删除本 session 生成的所有临时文件
    for (const filePath of _sessionFiles) {
      unlinkTempImage(filePath);
    }
    _sessionFiles.clear();
    _ctx = null;
    _queue = null;
    _pasting = false;
  });
}

// 保留导出便于潜在的单元测试引用
export type { PendingImage };
