import { readFileSync } from "node:fs";

/** Đọc prompts/<name>.md và thay {{key}}. */
export function loadPrompt(name: string, vars: Record<string, string> = {}): string {
  const raw = readFileSync(new URL(`../../prompts/${name}.md`, import.meta.url), "utf8");
  // Ghi chú <!-- ... --> trong file prompt là cho người đọc repo, không gửi cho model.
  return raw.replace(/<!--[\s\S]*?-->\s*/g, "").replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? "");
}
