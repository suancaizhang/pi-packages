/**
 * 核心类型定义
 *
 * ClipboardImage — 从剪贴板读到的原始图像
 * PendingImage   — 已入队等待附加到消息的图像（含临时文件路径）
 * ImageMarker    — 编辑框里的可见占位符
 *
 * 三者用 id (UUID) 关联，index 只是显示用的序号。
 */

export interface ClipboardImage {
  bytes: Uint8Array;
  /** 支持：image/png | image/jpeg | image/webp | image/gif | image/bmp */
  mimeType: string;
}

export interface PendingImage {
  /** UUID —— 唯一，即使 index 相同 */
  id: string;
  /** 已写入的临时文件绝对路径 */
  filePath: string;
  mimeType: string;
  /** 原始字节数 —— 用于预览标签，避免再读磁盘 */
  byteLength: number;
}

export interface ImageMarker {
  /** 与 PendingImage.id 对应 */
  id: string;
  /** 编辑框可见文本，如 "[Image #1] "（带尾空格便于用户继续输入） */
  text: string;
  /** 1-based 插入序号，用于 "[Image #N]" 中的 N */
  index: number;
}
