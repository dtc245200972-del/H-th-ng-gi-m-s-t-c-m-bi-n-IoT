# Hệ thống giám sát cảm biến IoT

Ứng dụng quản lý cảm biến, mô phỏng số đo và đưa số liệu vào RabbitMQ trước khi Worker kiểm tra ngưỡng và lưu kết quả vào PostgreSQL. Thông tin cấu hình cảm biến tiếp tục được lưu cục bộ trong JSON.

## Yêu cầu

- Node.js 18 trở lên
- Docker Desktop có hỗ trợ Docker Compose

## Chạy trên Windows

1. Mở Terminal tại thư mục dự án và khởi động RabbitMQ:

   ```powershell
   docker compose up -d
   ```

   Chờ container `rabbitmq` chuyển sang trạng thái `healthy` (`docker compose ps`) trước khi chạy ứng dụng.

2. Chờ RabbitMQ và PostgreSQL chuyển sang trạng thái `healthy` (`docker compose ps`), rồi cài package Node.js (chỉ cần làm lần đầu hoặc sau khi đổi dependencies):

   ```powershell
   npm install
   ```

3. Khởi động ứng dụng và consumer:

   ```powershell
   npm start
   ```

4. Mở [http://localhost:3000](http://localhost:3000). RabbitMQ Management có tại [http://localhost:15673](http://localhost:15673) với tài khoản phát triển `sensorhub` / `sensorhub-local`.

Docker Compose ánh xạ RabbitMQ sang cổng `5673`, giao diện quản lý sang `15673`, và PostgreSQL sang `5433` trên máy chủ cục bộ để tránh xung đột với dịch vụ đang dùng các cổng mặc định. Ứng dụng mặc định kết nối `amqp://sensorhub:sensorhub-local@localhost:5673` và `postgres://sensorhub:sensorhub-local@localhost:5433/sensorhub`. Có thể cấu hình `RABBITMQ_URL`, `DATABASE_URL` và `PORT` bằng biến môi trường. Ví dụ trong PowerShell:

```powershell
$env:RABBITMQ_URL = "amqp://sensorhub:sensorhub-local@localhost:5673"
$env:DATABASE_URL = "postgres://sensorhub:sensorhub-local@localhost:5433/sensorhub"
$env:PORT = "3000"
npm start
```

Nhấn **Ctrl + C** để dừng ứng dụng. Dừng broker bằng `docker compose down`; volume giữ dữ liệu RabbitMQ.

## Hàng đợi và xử lý lỗi

- Producer gửi JSON bền vững vào `sensor.readings`; API trả `202 Accepted` khi RabbitMQ xác nhận đã nhận thông điệp.
- Consumer (Monitor Worker) chạy cùng tiến trình ứng dụng, xử lý tuần tự và idempotent theo `messageId`, kiểm tra cảm biến/đơn vị/giá trị, so sánh ngưỡng và ghi số đo cùng trạng thái vào bảng PostgreSQL `sensor_readings`.
- Giá trị bằng ngưỡng được xem là `normal`; thấp hơn `minThreshold` là `below_threshold`; cao hơn `maxThreshold` là `above_threshold`. Mỗi cảm biến giữ tối đa 500 số đo gần nhất.
- Mỗi lần cảm biến vượt ngưỡng sẽ tạo một cảnh báo mức `warning` và đưa sự kiện bền vững vào hàng đợi `sensor.alerts`. Các lần vượt cùng chiều được gộp thành một cảnh báo đang hoạt động; số lần xuất hiện và giá trị gần nhất được cập nhật. Khi cảm biến gửi số đo bình thường, cảnh báo được đánh dấu đã xử lý; xác nhận cảnh báo không tự đóng cảnh báo.
- Sự kiện cảnh báo được ghi vào PostgreSQL cùng outbox trước khi gửi RabbitMQ, giúp thử gửi lại khi broker tạm thời gặp lỗi. Giao diện hiển thị cảnh báo đang hoạt động, trạng thái xác nhận/xử lý và hỗ trợ xác nhận cảnh báo chưa xử lý.
- Dashboard kết nối WebSocket tại `/ws`; Worker phát sự kiện `alert.created` và `sensor.updated` để cập nhật cảnh báo/trạng thái không cần tải lại trang. Server theo dõi client đang kết nối; trình duyệt tự kết nối lại với thời gian chờ tăng dần khi mất mạng.
- Khi khởi động lần đầu sau nâng cấp, dữ liệu cũ trong `data/readings.json` được nhập vào PostgreSQL một lần. Thông tin cảm biến vẫn được lưu trong `data/sensors.json`.
- Lỗi xử lý tạm thời được chuyển qua hàng đợi retry với độ trễ 5 giây, tối đa 3 lần retry; sau đó thông điệp được đưa vào `sensor.readings.dead`.
- Thông điệp sai định dạng hoặc không hợp lệ được chuyển thẳng vào dead-letter queue. Có thể kiểm tra queue và thông điệp tại RabbitMQ Management.
- Nếu RabbitMQ hoặc PostgreSQL chưa chạy hay URL kết nối sai, ứng dụng dừng khởi động và in lỗi kết nối; hãy khởi động cả hai dịch vụ rồi chạy lại.

## REST API

| Phương thức | Đường dẫn | Mô tả |
|---|---|---|
| `POST` | `/sensors` | Thêm cảm biến |
| `GET` | `/sensors` | Lấy danh sách cảm biến |
| `GET` | `/sensors/{id}` | Lấy chi tiết cảm biến |
| `PUT` | `/sensors/{id}` | Cập nhật cảm biến |
| `DELETE` | `/sensors/{id}` | Xóa cảm biến |
| `POST` | `/sensors/{id}/readings` | Đưa một số đo vào RabbitMQ |
| `GET` | `/sensors/{id}/readings?limit=20` | Lấy lịch sử số đo đã xử lý; có thể lọc bằng `start`, `end`, `minValue`, `maxValue`, `thresholdStatus` và phân trang bằng `page`, `limit` |
| `GET` | `/sensors/{id}/readings/latest` | Lấy số đo mới nhất đã xử lý; trả `null` nếu cảm biến chưa có số đo |
| `GET` | `/alerts?status=active&limit=100` | Lấy cảnh báo (`active`, `open`, `acknowledged`, `resolved`, `all`; tối đa 200) và bộ đếm trạng thái |
| `POST` | `/alerts/{id}/acknowledge` | Xác nhận cảnh báo đang mở |

Tạo/cập nhật cảm biến cần `code`, `name`, `type`, `unit`, `location`. Ngưỡng nhận số hoặc `null`; ngưỡng dưới phải nhỏ hơn ngưỡng trên. Mã cảm biến không phân biệt chữ hoa/chữ thường và phải duy nhất.

WebSocket dùng cùng host/cổng với Dashboard, đường dẫn `/ws`. Các thông điệp JSON có dạng `{"type":"alert.created","data":{...}}`, `{"type":"sensor.updated","data":{...}}` hoặc `{"type":"clients.count","data":{"count":1}}`.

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

Thông điệp chỉ xuất hiện trong `GET /sensors/{id}/readings` sau khi consumer xử lý thành công; mỗi dòng có `thresholdStatus`. Khi có tham số lọc hoặc `page`, API trả `{readings, total, page, limit, totalPages}`; nếu chỉ dùng `limit` hoặc không có tham số mới, API vẫn trả mảng như trước. Dashboard **Dữ liệu mới nhất** cho phép chọn loại/cảm biến, xem giá trị, thời điểm đo và trạng thái bình thường/cảnh báo, đồng thời làm mới thủ công; số đo đang theo dõi cũng cập nhật qua WebSocket. Khu vực **Lịch sử dữ liệu** hỗ trợ khoảng thời gian, giá trị, trạng thái, biểu đồ và phân trang. Giao diện **Mô phỏng dữ liệu** hỗ trợ nhiều cảm biến và chu kỳ gửi 1, 5, 10, 30 hoặc 60 giây.

`active` bao gồm cả cảnh báo đang mở và đã xác nhận. Chỉ cảnh báo `open` mới có thể xác nhận; cảnh báo đã xác nhận vẫn hoạt động cho đến khi một số đo bình thường giải quyết nó.

## Kiểm tra

```powershell
npm run check
npm test
```
