# Hệ thống giám sát cảm biến IoT

MVP quản lý cảm biến theo đặc tả: đăng ký, xem danh sách/chi tiết, cấu hình ngưỡng, cập nhật, xóa và theo dõi trạng thái Online/Offline. Ứng dụng gồm giao diện tiếng Việt và REST API, không cần cài package bên ngoài.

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

JSON khi tạo/cập nhật cần có `code`, `name`, `type`, `unit`, `location`. `minThreshold` và `maxThreshold` nhận số hoặc `null`; ngưỡng dưới phải nhỏ hơn ngưỡng trên. `status` nhận `online` hoặc `offline` (mặc định `offline` khi tạo). Mã cảm biến không phân biệt chữ hoa/chữ thường và phải duy nhất.

Trạng thái hiện được quản lý trong thông tin cảm biến; tích hợp MQTT/telemetry để cập nhật trạng thái tự động chưa nằm trong phạm vi đặc tả hiện tại.
