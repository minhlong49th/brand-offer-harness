import { readFileSync } from "node:fs";

/** Đọc prompts/<name>.md và thay {{key}}. */
export function loadPrompt(name: string, vars: Record<string, string> = {}): string {
  const raw = readFileSync(new URL(`../../prompts/${name}.md`, import.meta.url), "utf8");
  return raw.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? "");
}
