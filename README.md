# Hệ thống giám sát cảm biến IoT

Ứng dụng quản lý cảm biến, mô phỏng số đo và đưa số liệu vào RabbitMQ trước khi consumer xử lý. Dữ liệu cảm biến và số đo đã xử lý được lưu cục bộ.

## Yêu cầu

- Node.js 18 trở lên
- Docker Desktop có hỗ trợ Docker Compose

## Chạy trên Windows

1. Mở Terminal tại thư mục dự án và khởi động RabbitMQ:

   ```powershell
   docker compose up -d
   ```

   Chờ container `rabbitmq` chuyển sang trạng thái `healthy` (`docker compose ps`) trước khi chạy ứng dụng.

2. Cài package Node.js (chỉ cần làm lần đầu hoặc sau khi đổi dependencies):

   ```powershell
   npm install
   ```

3. Khởi động ứng dụng và consumer:

   ```powershell
   npm start
   ```

4. Mở [http://localhost:3000](http://localhost:3000). RabbitMQ Management có tại [http://localhost:15672](http://localhost:15672) với tài khoản phát triển `sensorhub` / `sensorhub-local`.

Ứng dụng mặc định kết nối `amqp://sensorhub:sensorhub-local@localhost:5672`. Có thể cấu hình `RABBITMQ_URL` và `PORT` bằng biến môi trường. Ví dụ trong PowerShell:

```powershell
$env:RABBITMQ_URL = "amqp://sensorhub:sensorhub-local@localhost:5672"
$env:PORT = "3000"
npm start
```

Nhấn **Ctrl + C** để dừng ứng dụng. Dừng broker bằng `docker compose down`; volume giữ dữ liệu RabbitMQ.

## Hàng đợi và xử lý lỗi

- Producer gửi JSON bền vững vào `sensor.readings`; API trả `202 Accepted` khi RabbitMQ xác nhận đã nhận thông điệp.
- Consumer (Monitor Worker) hiện chạy cùng tiến trình ứng dụng, xử lý tuần tự và idempotent theo `messageId`, kiểm tra sensor/đơn vị/giá trị rồi lưu tối đa 500 số đo gần nhất cho mỗi cảm biến vào `data/readings.json`.
- Lỗi xử lý tạm thời được chuyển qua hàng đợi retry với độ trễ 5 giây, tối đa 3 lần retry; sau đó thông điệp được đưa vào `sensor.readings.dead`.
- Thông điệp sai định dạng hoặc không hợp lệ được chuyển thẳng vào dead-letter queue. Có thể kiểm tra queue và thông điệp tại RabbitMQ Management.
- Nếu broker chưa chạy hoặc URL kết nối sai, ứng dụng dừng khởi động và in lỗi kết nối; hãy khởi động RabbitMQ rồi chạy lại.

## REST API

| Phương thức | Đường dẫn | Mô tả |
|---|---|---|
| `POST` | `/sensors` | Thêm cảm biến |
| `GET` | `/sensors` | Lấy danh sách cảm biến |
| `GET` | `/sensors/{id}` | Lấy chi tiết cảm biến |
| `PUT` | `/sensors/{id}` | Cập nhật cảm biến |
| `DELETE` | `/sensors/{id}` | Xóa cảm biến |
| `POST` | `/sensors/{id}/readings` | Đưa một số đo vào RabbitMQ |
| `GET` | `/sensors/{id}/readings?limit=20` | Lấy số đo đã xử lý gần nhất |

Tạo/cập nhật cảm biến cần `code`, `name`, `type`, `unit`, `location`. Ngưỡng nhận số hoặc `null`; ngưỡng dưới phải nhỏ hơn ngưỡng trên. Mã cảm biến không phân biệt chữ hoa/chữ thường và phải duy nhất.

Gửi số đo bằng JSON `{"value": 25.4}`. Ví dụ phản hồi `202`:

```json
{
  "messageId": "uuid",
  "status": "queued",
  "value": 25.4,
  "unit": "°C",
  "queuedAt": "2026-01-01T12:00:00.000Z"
}
```

Thông điệp chỉ xuất hiện trong `GET /sensors/{id}/readings` sau khi consumer xử lý thành công. Giao diện **Mô phỏng dữ liệu** hỗ trợ nhiều cảm biến và chu kỳ gửi 1, 5, 10, 30 hoặc 60 giây.

## Kiểm tra

```powershell
npm run check
npm test
```
