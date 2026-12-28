/** Luật about Long duyệt 26/12/2026: 2–3 câu, 300–500 ký tự, một đoạn chữ thường, câu đầu <= 155 ký tự. */
export function checkAbout(about: string, brand: string): string[] {
  const issues: string[] = [];
  if (about.length < 300 || about.length > 500) issues.push(`length ${about.length}, need 300-500`);
  if (/[\r\n]/.test(about)) issues.push("has line breaks");
  if (/(\*\*|__|^#|\[[^\]]+\]\(|^\s*[-*] )/m.test(about)) issues.push("has markdown");
  const sentences = about.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [about];
  if (sentences.length < 2 || sentences.length > 3) issues.push(`${sentences.length} sentences, need 2-3`);
  const first = (sentences[0] ?? "").trim();
  if (first.length > 155) issues.push(`first sentence ${first.length} chars, need <= 155`);
  const letters = (x: string) => x.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");
  const word = letters(brand.split(/\s+/)[0] ?? "");
  if (word && !letters(first).includes(word)) issues.push("first sentence lacks brand name");
  if (/\b(code|coupon|% off|discount|sale)\b/i.test(about)) issues.push("mentions offers");
  return issues;
}
