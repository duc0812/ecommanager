# Pressify trong Ecom Manager

[Tài liệu Pressify Seller API](https://pressify.us/docs/api/index.html) mô tả cách lấy khóa, tạo đơn, kiểm tra trạng thái và hủy đơn.

## Kết nối một store

1. Vào **Fulfillment › Suppliers**. Nếu chưa có Pressify, chọn **Install** ở thẻ Pressify. Mã xưởng và API type đều là `pressify`.
2. Mở **Setup › Fulfill › Pressify**. Chọn store Shopify, đối chiếu đúng store trong **Pressify › Dashboard › Stores** rồi dán **Store API key** vào ô mật khẩu. Chỉ Super Admin lưu hoặc gỡ khóa. Giữ khóa trong màn hình này và tránh gửi khóa qua chat.
3. Chọn **Kiểm tra và lưu**. Ecom gọi `GET /orders` với một kết quả để kiểm tra quyền đọc trước khi lưu. Nếu thất bại, khóa cũ được giữ nguyên. Mỗi store Shopify có một cấu hình riêng. Cùng một khóa chỉ được dùng cho nhiều store khi người quản lý chủ động nhập cho từng store.
4. Chọn **Catalog và ghép SKU**. Đối chiếu sản phẩm, màu, size và `variant_id`. Nếu thiếu sản phẩm trong Ecom, chọn biến thể, nhập giá phôi USD theo tài khoản rồi thêm SKU. Với biến thể thiếu mã chữ, Ecom tạo mã nội bộ dạng `PF-3264`. Mã gửi qua API vẫn là số `3264`. Giá nội bộ trong catalog công khai của Pressify không được dùng làm giá phôi.
5. Ghép SKU trong Product Mapping với đúng biến thể khách mua. Cấu hình template theo mặt in. Việc thêm SKU không tự chuyển các đơn có sẵn sang Pressify.

## Trước khi xác nhận gửi

- Vào **Duyệt sản xuất** và soát lại mã biến thể, số lượng, địa chỉ, mặt in và mockup. Nút gửi tạo **đơn thật** với `order_status=new_order`. Pressify mua nhãn theo địa chỉ. Mặc định in theo phương thức của xưởng và giao `standard`. Có thể chọn giao `priority` theo SKU. Các dòng gửi cùng lần phải cùng cách giao.
- Mỗi dòng cần task DONE, link design của chính dòng, file PNG đúng khổ và ít nhất một mockup PNG hoặc JPEG của dòng đó. Ecom tạo link HTTPS tải trực tiếp. Ghi chú CS và email người mua được giữ trong Ecom.
- Dùng tên vùng `Front`, `Back`, `Left Sleeve`, `Right Sleeve`, `Hood`, `Cross Shoulder Front`, `Cross Shoulder Back` hoặc `Collar`. Chỉ dùng `Print` hay `Artwork` khi mẫu của xưởng có đúng một mặt. Khổ in lấy từ `GET /product-templates/{product_id}?size=…`. Riêng tay áo hoodie/sweatshirt dùng 1300×5100 hoặc 1300×5400 theo sheet “Pressify Khung in”, vì API trả nhầm khổ áo thun 1300×1300. Nếu Pressify trả về danh sách trống, Ecom chỉ dùng rập Pressify 300 dpi được gán trực tiếp cho SKU khi rập này cũng là rập của dòng đơn. Mỗi mặt phải có tên cụ thể và đúng kích thước. Lỗi kết nối, thiếu rập hoặc sai khổ đều chặn gửi.
- Tích hợp này dùng đơn thường, nhãn của xưởng và đồng bộ định kỳ. Chưa có luồng nhãn tự mua, phụ kiện, DTG tùy chọn, oversize hoặc vị trí `special`. Cài đặt không tự tạo đơn thử, đơn thật hay đăng ký webhook.

## Sau khi gửi

- Pressify có thể tự trừ ví sau 60 phút nếu tài khoản bật tự thanh toán. Đơn còn `pending` và chưa thanh toán chỉ có thể hủy qua API trong 60 phút đầu. Admin xác nhận hủy ở cửa sổ đơn. Chỉ hoàn tác xuất khi xưởng xác nhận đã hủy.
- Nếu mất kết nối, chọn **Cập nhật trạng thái**. Ecom đối chiếu `ref_id`, mã đơn và các biến thể trước khi ghi nhận. Không tạo lại bằng tay khi Ecom đang chờ phản hồi. Lần gửi sau khi hủy hoặc gửi các dòng duyệt sau sẽ dùng hậu tố `-R2`, `-R3`.
- Giá khi tạo đơn là tạm tính. Đồng bộ lấy `paid_cost` sau khi đã thanh toán. Khi xưởng trả `shipped` và `tracking_id`, tracking được ghi vào đúng các dòng của lần gửi để Auto Fulfill xử lý. Nếu xưởng báo `wrongsize`, liên hệ xưởng để sửa file.
