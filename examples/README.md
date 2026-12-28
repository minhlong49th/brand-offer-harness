# File mẫu và cách điền

Ba file mẫu trong thư mục này dùng domain giả (example-socks.com, example-tea.co.uk, example-shoes.com). Sao chép file, xoá các dòng mẫu và điền dữ liệu thật. Lưu dưới dạng CSV UTF-8 (Google Sheet: File > Download > CSV; Excel: "CSV UTF-8").

| File | Dùng cho lệnh | Khi nào dùng |
|---|---|---|
| `links.txt` | `pnpm harness run examples/links.txt` | Có affiliate link, cần harness tự tìm thông tin brand và offer |
| `offers-importer.csv` | `pnpm harness verify examples/offers-importer.csv` | Đã có offer theo đúng 18 cột importer của coupon-aggregator, cần kiểm còn dùng được không |
| `offers-simple.csv` | `pnpm harness verify examples/offers-simple.csv` | Đã có offer ở dạng gọn (xuất từ NocoDB, Sheet), cần kiểm còn dùng được không |

## 1. links.txt: danh sách affiliate link

- Mỗi dòng một link. Dòng trống và dòng bắt đầu bằng `#` bị bỏ qua.
- Dùng được: link thẳng tới site brand (UpPromote `?sca_ref=`, GoAffPro `?ref=`, Tapfiliate, ...), link Awin có `ued=`, ShareASale có `urllink=`, CJ có `url=`.
- Không dùng được: link rút gọn của Impact (sjv.io, pxf.io, ...) vì không thấy trang đích. Thay bằng địa chỉ site brand.
- Harness không mở link affiliate, chỉ đọc domain từ link, nên không tạo click.
- Kết quả nằm trong `eval/runs/<thời điểm>/offers.csv`, đúng 18 cột của importer, để duyệt rồi import.

## 2. offers-importer.csv: 18 cột của importer

Dòng đầu phải là đúng 18 tên cột theo thứ tự trong file mẫu. Mỗi offer một dòng; một brand có nhiều offer thì lặp lại các cột brand.

| Cột | Bắt buộc | Cách điền |
|---|---|---|
| `brand` | có | Tên brand như trên site |
| `market` | có | Một trong `US`, `UK`, `CA`, `AU`, `DE`, `EU` |
| `brand_type` | có | `dtc` (bán hàng) hoặc `saas` (phần mềm) |
| `categories` | có | 1 hoặc 2 tên danh mục, cách nhau bằng `\|`, viết đúng tên hiển thị trong coupon-aggregator (ví dụ `Women's Clothing\|Men's Clothing`). Danh sách đầy đủ ở `config/enums.json` |
| `domain` | có | Domain không có `https://` và `www.`, ví dụ `example-socks.com` |
| `affiliate_link` | có | Link affiliate của bạn |
| `logo` | không | URL ảnh PNG, JPEG hoặc WebP qua https, tối đa 5 MB. Chỉ ở dòng đầu của mỗi brand, các dòng sau để trống. Brand đã có thì để trống |
| `about` | không | 2–3 câu, 300–500 ký tự, chữ thường không định dạng, câu đầu tối đa 155 ký tự. Chỉ ở dòng đầu của mỗi brand + market. Có dấu phẩy thì bọc cả ô trong ngoặc kép |
| `kind` | có | `code` hoặc `deal` |
| `code` | với code | Mã giảm giá, viết đúng như khách gõ. Deal để trống |
| `target_url` | với deal | Trang có deal, phải cùng domain với brand. Code để trống |
| `discount_type` | có | Một trong `% off`, `amount off`, `up to % off`, `free shipping`, `free trial`, `other` |
| `value` | tuỳ loại | Chỉ con số: `10` cho 10%, `15` cho $15. Để trống khi `free shipping`, `free trial`, `other` |
| `min_order` | không | Giá trị đơn tối thiểu, chỉ con số, lớn hơn 0 |
| `product` | không | Sản phẩm hoặc nhóm sản phẩm được áp dụng, nếu offer chỉ cho một phần |
| `title` | có | Tối đa 60 ký tự, không chứa mã code |
| `ends` | không | Ngày hết hạn dạng `YYYY-MM-DD` |
| `exclusive` | với code | `yes` cho code riêng của bạn, `no` cho code công khai. Deal để trống. Harness không thử giỏ code `yes` |

## 3. offers-simple.csv: dạng gọn để kiểm

Lệnh `verify` nhận cột theo tên, không cần đủ 18 cột, không cần đúng thứ tự. Tên cột không phân biệt chữ hoa, bỏ qua khoảng trắng, gạch dưới và gạch ngang.

| Trường | Tên cột nhận được | Ghi chú |
|---|---|---|
| domain | `domain`, `store`, `website`, `site`, `store url` | Thiếu thì lấy từ link deal hoặc `affiliate_link` |
| loại | `kind`, `type`, `offer type` | `code`/`coupon` hoặc `deal`/`sale`. Thiếu thì dòng có code là code, không có là deal |
| code | `code`, `coupon`, `coupon code`, `promo code`, `voucher` | |
| trang deal | `target_url`, `link`, `url`, `deal url`, `landing page` | Deal không có link thì kiểm trang chủ |
| mức giảm | `value`, `discount`, `amount`, `percent` | `10%`, `10`, `$15` đều được; harness lấy con số |
| loại giảm | `discount_type` | Không bắt buộc; thiếu thì đoán từ `title` (`%`, `$`, `£`, "free shipping") |
| tiêu đề | `title`, `name`, `offer`, `description` | Dùng để nhận "first order" và loại giảm |
| hết hạn | `ends`, `expiry`, `expires`, `end date`, `valid until` | `YYYY-MM-DD` hoặc `dd/mm/yyyy` |
| market | `market`, `country` | Để thử giỏ đúng quốc gia và tiền tệ |

Các cột khác (ghi chú, id trong NocoDB, ...) được giữ nguyên trong file kết quả.

## Kết quả của verify

`eval/verify/<thời điểm>/verified.csv` có mọi cột của file gốc và thêm 3 cột:

| `verify_status` | Nghĩa |
|---|---|
| `valid` | Code áp được trong giỏ, hoặc deal còn trên trang |
| `invalid` | Giỏ từ chối code, hoặc store tắt mã giảm giá |
| `expired` | Đã qua ngày hết hạn, hoặc trang ghi deal đã kết thúc |
| `not_found` | Trang của deal không còn (404) hoặc bị chuyển về trang chủ |
| `not_on_page` | Trang còn nhưng không thấy mức giảm |
| `untested` | Không thử được: cần trình duyệt (Magento, BigCommerce), chỉ thử ở checkout, chỉ cho đơn đầu, ... |
| `blocked` | Store trả 403, 429 hoặc trang kiểm tra bot; harness dừng store đó, không thử vượt |
| `error` | Lỗi kỹ thuật hoặc thiếu domain; xem `verify_detail` |

`verify_detail` ghi lý do (ví dụ "applied in cart (10%), cart 50 -> 45 USD"), `verified_at` là thời điểm kiểm. `summary.md` đếm số offer theo từng trạng thái.

## Lỗi thường gặp

- Ô có dấu phẩy (thường là `about` hoặc `title`) mà không bọc ngoặc kép: cột bị lệch.
- `categories` viết slug (`womens-clothing`) thay vì tên hiển thị: importer từ chối.
- `value` có ký hiệu trong file 18 cột (`10%`): importer cần con số `10`. Lệnh `verify` thì chấp nhận cả hai.
- `target_url` của deal ở domain khác domain brand: importer từ chối.
