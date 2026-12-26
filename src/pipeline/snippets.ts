const SIGNAL = /(\d{1,3}\s?%|[$£€]\s?\d+|\bcode\b|promo|coupon|discount|free (shipping|delivery|gift)|\bbogo\b|buy \d+ get|save \d+)/gi;

/** Chỉ giữ đoạn quanh dấu hiệu khuyến mãi; trang không có đoạn nào thì không gọi model. */
export function snippets(text: string, radius = 240): string {
  const spans: [number, number][] = [];
  for (const m of text.matchAll(SIGNAL)) {
    const s = Math.max(0, (m.index ?? 0) - radius), e = Math.min(text.length, (m.index ?? 0) + m[0].length + radius);
    const last = spans[spans.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e); else spans.push([s, e]);
  }
  return spans.map(([s, e]) => text.slice(s, e)).join("\n---\n");
}
