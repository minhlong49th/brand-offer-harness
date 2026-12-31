/** Long (31/12/2026): product tối đa 60 ký tự. Cắt ở ranh giới từ, bỏ dấu câu thừa ở cuối, không thêm "...". */
export const PRODUCT_MAX = 60;

export function clipProduct(p: string | null | undefined): string | null {
  if (!p) return null;
  const s = p.replace(/\s+/g, " ").trim();
  if (!s) return null;
  if (s.length <= PRODUCT_MAX) return s;
  const cut = s.slice(0, PRODUCT_MAX + 1);
  const at = cut.lastIndexOf(" ");
  const out = (at >= 20 ? cut.slice(0, at) : s.slice(0, PRODUCT_MAX)).replace(/[\s,;:&+\-–—/(]+$/, "");
  return out || null;
}
