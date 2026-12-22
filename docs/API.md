# FallWatch API

Backend đang phát triển ở `software/apps/api`: Node.js, Express, PostgreSQL và MQTT. Dashboard React nằm trong `software/apps/dashboard`. Bản FastAPI/SQLite tại `backend/` là prototype cũ và không dùng trong luồng MVP hiện tại; xem [`backend/README.md`](../backend/README.md).

Hợp đồng MQTT dùng chung cho firmware, API và simulator nằm tại [`software/apps/api/src/mqtt/CONTRACT.md`](../software/apps/api/src/mqtt/CONTRACT.md). Nhận diện té ngã V1 dùng nhãn nhị phân `NORMAL`/`FALL`; nhãn hoạt động là trường riêng. Dữ liệu mô phỏng phải có `source: SIMULATION` và không được tính là dữ liệu đánh giá TinyML trên thiết bị thật.

## Chạy lần đầu

1. Sao chép `software/.env.example` thành `software/.env`. Đặt `DATABASE_URL`, `MQTT_URL`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `JWT_SECRET`, `DEVICE_API_KEY` và thông tin `ADMIN_*`. Hai secret `JWT_SECRET` và `DEVICE_API_KEY` phải dài ít nhất 32 ký tự. `CORS_ORIGINS` mặc định cho dashboard local; production phải khai báo origin HTTPS của web app. Không commit file `.env`.
2. Chạy PostgreSQL và Mosquitto theo `software/infra/compose.yaml`.
3. Từ thư mục `software/`, chạy `npm install`, `npm run db:migrate`, `npm run admin:bootstrap`, rồi `npm run dev`.
4. Mở dashboard tại `http://localhost:5173`; đăng nhập bằng email/mật khẩu admin đã cấu hình.

## REST API

Health check, đăng ký và đăng nhập không cần token. Đăng ký công khai luôn tạo role `CAREGIVER`; role `ADMIN` chỉ được cấp qua bootstrap/quản trị. Các route dashboard yêu cầu `Authorization: Bearer <token>`; quản lý tài khoản khác yêu cầu role `ADMIN`.

| Method | Path | Mục đích |
| --- | --- | --- |
| GET | `/api/v1/health` | HTTP 200 khi PostgreSQL/MQTT sẵn sàng; HTTP 503 kèm trạng thái khi một dịch vụ chưa sẵn sàng |
| POST | `/api/v1/auth/login` | Đăng nhập, nhận access token |
| POST | `/api/v1/auth/register` | Đăng ký tài khoản caregiver, nhận access token; email trùng trả HTTP 409 |
| GET | `/api/v1/auth/me` | Thông tin tài khoản hiện tại |
| GET, POST | `/api/v1/users` | Liệt kê/tạo tài khoản (ADMIN) |
| PATCH | `/api/v1/users/:id/active` | Khóa/mở tài khoản (ADMIN) |
| GET | `/api/v1/devices` | Danh sách thiết bị |
| GET | `/api/v1/devices/latest` | Thiết bị có dữ liệu gần nhất |
| POST | `/api/v1/devices` | Đăng ký thiết bị; admin có thể gửi `user_id`, caregiver có thể nhận thiết bị chưa được gán |
| PATCH | `/api/v1/devices/:deviceId` | Đổi tên thiết bị |
| GET | `/api/v1/telemetry?device_id=...&limit=100` | Dữ liệu cảm biến có phân trang cursor |
| GET | `/api/v1/telemetry/:deviceId` | Dữ liệu theo thiết bị |
| GET | `/api/v1/activities?device_id=...&from_date=YYYY-MM-DD&to_date=YYYY-MM-DD&limit=100` | Lịch sử hoạt động; lọc theo thiết bị và khoảng ngày bao gồm cả ngày cuối |
| GET | `/api/v1/alerts?status=UNRESOLVED&device_id=...` | Danh sách cảnh báo; có thể lọc theo thiết bị |
| POST | `/api/v1/alerts` | Gửi FALL/SOS từ thiết bị bằng `x-device-key`; nguồn lấy từ namespace thiết bị |
| PATCH | `/api/v1/alerts/:id/resolve` | Đánh dấu cảnh báo đã xử lý |
| GET | `/api/v1/events?device_id=...` | Lịch sử sự kiện; có thể lọc theo thiết bị |
| POST | `/api/v1/events/sos` | Người dùng đã đăng nhập gửi SOS cho thiết bị mình được gán (ADMIN có thể gửi cho mọi thiết bị); bắt buộc có `event_id` ổn định để retry idempotent |
| PATCH | `/api/v1/events/:id/ack` | Xác nhận sự kiện trong phạm vi thiết bị được gán |
| GET | `/api/v1/statistics/overview?device_id=...` | Thống kê tổng quan; có thể lọc theo thiết bị |
| GET | `/api/v1/statistics/activities?device_id=...` | Phân bố hoạt động hôm nay; có thể lọc theo thiết bị |
| GET | `/api/v1/statistics/alerts?device_id=...` | Cảnh báo theo ngày; có thể lọc theo thiết bị |

`GET /api/v1/telemetry` trả tối đa 500 bản ghi, mặc định 48, cùng `has_more` và `next_cursor`. Gửi cả `before_recorded_at` và `before_id` trong trang kế tiếp; cursor dùng cặp thời gian/ID để giữ thứ tự ổn định khi nhiều mẫu có cùng timestamp. API tiếp tục áp dụng quyền caregiver/admin và bộ lọc `device_id` cho mọi trang.

Thiết bị có thể gửi telemetry qua `POST /api/v1/telemetry`. Ví dụ:

```json
{
  "device_id": "esp32s3-01",
  "activity": "WALKING",
  "fall_detected": false,
  "confidence": 0.964,
  "ax": 0.32,
  "ay": -0.56,
  "az": 9.81,
  "battery_percent": 82,
  "rssi": -61
}
```

Các endpoint ghi dữ liệu thiết bị yêu cầu header `x-device-key`. Namespace `demo-*` dành riêng cho dữ liệu mô phỏng: telemetry trên namespace đó phải có `source: "SIMULATION"`; namespace thiết bị thật phải có `source: "DEVICE"` (mặc định). REST và MQTT áp dụng cùng quy tắc. Alert và SOS lấy nguồn từ ID thiết bị thay vì tin vào nguồn do payload gửi. Khi lưu và phát realtime, SIMULATION luôn có `prediction`, `confidence`, `model_version`, `inference_ms` null; các trường hoạt động mô phỏng vẫn được giữ để thử giao diện. Bản ghi trùng có cùng `message_id`/`event_id` được chấp nhận idempotently với HTTP 200 và không phát lại sự kiện Socket.IO.

Với firmware MPU6050 hiện tại, `ax/ay/az` dùng m/s² và `gx/gy/gz` dùng độ/giây. Bộ thu CSV ghi gia tốc theo g và gyro theo độ/giây; giữ rõ các đơn vị này khi tiền xử lý và huấn luyện.

## MQTT và realtime

Prefix topic mặc định là `eldercare`; API subscribe các topic QoS 1:

- `eldercare/{device_id}/telemetry`: trục IMU, hoạt động, confidence, pin, RSSI và dữ liệu sức khỏe tùy chọn.
- `eldercare/{device_id}/alert`: JSON gồm `type` (`FALL` hoặc `SOS`), `message`, `confidence` tùy chọn.
- `eldercare/{device_id}/status`: `status` (`ONLINE` hoặc `OFFLINE`) và `firmware_version` tùy chọn.

Socket.IO phát các event `telemetry`, `alert`, `device:status`; client kết nối cần gửi access token tại `auth.token`. Payload được kiểm tra schema trước khi ghi PostgreSQL. Các giá trị nhịp tim/SpO₂ chỉ được lưu khi phần cứng thực sự cung cấp, không suy ra từ IMU.
