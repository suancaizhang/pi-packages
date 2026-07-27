import type { SubagentOrigin } from "./domain.ts";

export const BTW_TITLE_MAX_LENGTH = 60;

export function deriveBtwTitle(prompt: string): string {
  const firstLine = prompt.split("\n").find(l => l.trim())?.trim();
  const title = firstLine?.replace(/\s+/g, " ") ?? "";
  if (!title) return "by the way";
  const cps = Array.from(title);
  if (cps.length <= BTW_TITLE_MAX_LENGTH) return title;
  return `${cps.slice(0, BTW_TITLE_MAX_LENGTH - 1).join("")}…`;
}

export function isModelVisible(snap: { readonly origin: SubagentOrigin }) {
  return snap.origin === "model";
}