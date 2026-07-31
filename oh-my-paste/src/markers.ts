/**
 * 占位符队列 + 提交时展开逻辑
 *
 * 关键不变量：
 *   markerKey(m) = m.text.trim()
 *
 * 检测和匹配都用 trimmed key，防止用户手动增删空格造成漏匹配。
 *
 * 提交路径（**不走 pi.on("input", { images })` 内嵌 ImageContent**）：
 *   用户文本："分析这个 [Image #1] 里的按钮"
 *   展开后：  "分析这个 the image at /tmp/pi-omp-xxx.png 里的按钮"
 *   模型看到路径 → 自动 read → 走 pi 官方图像通道
 */

import { randomUUID } from "node:crypto";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ClipboardImage, ImageMarker, PendingImage } from "./types.ts";
import { writeTempImage } from "./tmpfile.ts";

// ── 队列结构 ───────────────────────────────────────────────────────────────

export interface ImageQueue {
  images: PendingImage[];
  markers: ImageMarker[];
  nextIndex: number;
}

export function createQueue(): ImageQueue {
  return { images: [], markers: [], nextIndex: 1 };
}

/**
 * 清空队列。**不**删除临时文件 —— 文件的生命周期由 session_shutdown 统一管理，
 * 提交后要留给模型后续可能的复读。
 */
export function resetQueue(queue: ImageQueue): void {
  queue.images.length = 0;
  queue.markers.length = 0;
  queue.nextIndex = 1;
}

/** marker 的匹配 key —— 去尾空格 */
export function markerKey(m: ImageMarker): string {
  return m.text.trim();
}

// ── 入队 ───────────────────────────────────────────────────────────────────

/**
 * 把一张图像写入临时文件并入队，同时把占位符插入编辑框。
 * 返回生成的 marker，调用方可以做 notify。
 */
export function enqueueImage(
  queue: ImageQueue,
  image: ClipboardImage,
  ctx: ExtensionContext,
): { marker: ImageMarker; pending: PendingImage } {
  const id = randomUUID();
  const filePath = writeTempImage(image.bytes, image.mimeType);
  // 尾部保留一个空格，用户可以直接接着输入而不需要手动敲空格
  const placeholder = `[Image #${queue.nextIndex}] `;

  const pending: PendingImage = {
    id,
    filePath,
    mimeType: image.mimeType,
    byteLength: image.bytes.length,
  };
  queue.images.push(pending);

  const marker: ImageMarker = {
    id,
    text: placeholder,
    index: queue.nextIndex,
  };
  queue.markers.push(marker);
  queue.nextIndex += 1;

  // 把占位符文本插到编辑框光标处
  ctx.ui.pasteToEditor(placeholder);
  return { marker, pending };
}

// ── 提交时展开 ────────────────────────────────────────────────────────────

/** 检测提交文本里是否还有任何 marker key */
export function textHasAnyMarker(queue: ImageQueue, text: string): boolean {
  for (const marker of queue.markers) {
    if (text.includes(markerKey(marker))) return true;
  }
  return false;
}

/**
 * 把文本中的 "[Image #N]" 占位符替换为 "the image at /tmp/xxx.png"，
 * 引导模型走 read 工具读取。
 *
 * 返回：
 *   - transformed：替换后的文本
 *   - attached：本次真正被引用的 PendingImage 列表（用于预览）
 */
export function expandMarkersInText(
  queue: ImageQueue,
  text: string,
): { transformed: string; attached: PendingImage[] } {
  let transformed = text;
  const attached: PendingImage[] = [];

  for (const marker of queue.markers) {
    const key = markerKey(marker);
    if (!transformed.includes(key)) continue;

    const pending = queue.images.find((img) => img.id === marker.id);
    if (!pending) continue;

    // 用「the image at PATH」引导模型 read；用 split/join 避免 regex 特殊字符
    const replacement = `the image at ${pending.filePath}`;
    transformed = transformed.split(key).join(replacement);
    attached.push(pending);
  }

  return { transformed, attached };
}
