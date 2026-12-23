# Hệ thống giám sát cảm biến IoT

MVP quản lý cảm biến theo đặc tả: đăng ký, xem danh sách/chi tiết, cấu hình ngưỡng, cập nhật, xóa, theo dõi trạng thái Online/Offline và mô phỏng số đo từ nhiều thiết bị. Ứng dụng gồm giao diện tiếng Việt và REST API, không cần cài package bên ngoài.

## Chạy ứng dụng

Cần Node.js 18 trở lên.

```powershell
node server.js
```

Mở [http://localhost:3000](http://localhost:3000). Đặt biến môi trường `PORT` để sử dụng cổng khác. Dữ liệu được lưu bền vững trong `data/sensors.json` (tạo tự động).

## REST API

| Phương thức | Đường dẫn | Mô tả |
|---|---|---|
| `POST` | `/sensors` | Thêm cảm biến |
| `GET` | `/sensors` | Lấy danh sách cảm biến |
| `GET` | `/sensors/{id}` | Lấy chi tiết cảm biến |
| `PUT` | `/sensors/{id}` | Cập nhật cảm biến |
| `DELETE` | `/sensors/{id}` | Xóa cảm biến |
| `POST` | `/sensors/{id}/readings` | Gửi một số đo cho cảm biến |
| `GET` | `/sensors/{id}/readings?limit=20` | Lấy số đo gần nhất (mặc định 100, tối đa 100) |

JSON khi tạo/cập nhật cần có `code`, `name`, `type`, `unit`, `location`. `minThreshold` và `maxThreshold` nhận số hoặc `null`; ngưỡng dưới phải nhỏ hơn ngưỡng trên. `status` nhận `online` hoặc `offline` (mặc định `offline` khi tạo). Mã cảm biến không phân biệt chữ hoa/chữ thường và phải duy nhất.

Gửi số đo bằng JSON `{"value": 25.4}`; giá trị phải là số hữu hạn và đơn vị được lấy từ cảm biến. Một số đo hợp lệ sẽ đánh dấu cảm biến Online và cập nhật `lastSeenAt`. Mỗi cảm biến lưu tối đa 500 số đo gần nhất trong `data/readings.json`; cả dữ liệu cảm biến và số đo được tạo tự động, không đưa vào Git.

Trong giao diện, chọn **Mô phỏng dữ liệu** để chọn nhiều cảm biến và chu kỳ gửi 1, 5, 10, 30 hoặc 60 giây. **Tạo cảm biến mẫu** tạo ba cảm biến nhiệt độ, độ ẩm và ánh sáng. Trình mô phỏng gửi ngay một số đo khi bắt đầu, sau đó gửi định kỳ khi trang đang mở; kết quả thành công/thất bại được hiển thị trong hộp thoại. Dừng mô phỏng hoặc đóng trang sẽ ngừng gửi.
