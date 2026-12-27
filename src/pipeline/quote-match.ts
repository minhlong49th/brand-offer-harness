/**
 * So quote của model với chữ trên trang mà không phụ thuộc cách tách chữ. Cheerio nối chữ của hai khối liền nhau
 * không có khoảng trắng ("Use code" + "WELCOME10" thành "Use codeWELCOME10"), còn model hay chép lại có khoảng trắng,
 * nên chỉ so chữ cái, chữ số và các ký hiệu tiền, phần trăm. Quote vẫn phải nằm liền một đoạn trên trang.
 */
export const loose = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}%$£€]+/gu, "");

export function quoteOnPage(quote: string, pageText: string): boolean {
  const q = loose(quote);
  return q.length >= 4 && loose(pageText).includes(q);
}
