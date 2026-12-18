# Link Drive trên card Design Studio — thiết kế (2026-12-18)

Chủ shop duyệt trong chat ngày 18/12/2026.

## Mục đích
Nhân sự tải được file design gốc của một dòng ngay từ card, không cần mở task. "File gốc" = file in / mockup đã làm cho chính dòng đó (thư mục Drive của task, có `_old` chứa bản cũ), không phải Master của sản phẩm.

## Phạm vi
- Card **Duyệt sản xuất** (`HubCard`).
- Card **hàng task bên trái** (`Queue` → `QueueRow`, dùng ở Files in / Duyệt mẫu / Mapping / Template).
- Không làm: bảng Đã chuyển xưởng, Master sản phẩm, nút tải zip qua server.

## Cách làm (đã chọn)
Link tới thư mục Drive của dòng (`DesignTask.driveFolderUrl`, đã chia sẻ "ai có link đều xem"; Drive có nút tải cả thư mục thành zip).
- Bỏ: nút "Tải zip" qua server (phải kéo file từ Drive về rồi stream, nặng); menu từng file trên card (card nhỏ, rối).

## Hành vi
- **HubCard:** dòng dưới cùng (giá · ngày) có link `Drive` (icon `folder_open`), mở tab mới tới thư mục của dòng đang hiện trên card (`view.first`). Chưa có thư mục → phần đầu tiên của `designDriveLink` của dòng (link Drive file, hoặc `/api/design-studio/file/<id>` khi file còn trên server). Không có cả hai → chữ mờ "Chưa có Drive". Bấm link không mở task.
- **QueueRow:** icon `folder_open` cạnh avatar, chỉ hiện khi task đã có thư mục; bấm mở Drive, không chọn task. Hàng vẫn là một phần tử `role="button"` (Enter / Space chọn task) vì `<a>` không được nằm trong `<button>`.
- API danh sách task (`listTasks` → `TaskRow`) trả thêm `driveFolderUrl` (qua `safeHttpUrl`).

## Ràng buộc
- Không đổi schema / DB. Không đụng luật gửi xưởng (`isOwnDesignLink`), chỉ đọc link.
- Chỉ nhận link `http(s)://` hoặc đường dẫn file app `/api/design-studio/file/`; giá trị khác bị bỏ.
- Chưa commit / push / deploy khi chủ shop chưa cho.
