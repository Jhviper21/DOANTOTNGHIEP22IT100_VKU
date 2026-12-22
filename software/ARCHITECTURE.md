# Kiến trúc FallWatch

```mermaid
flowchart LR
  IMU[MPU6050 GY-521] --> ESP[ESP32-S3<br/>TinyML]
  PPG[MAX30102<br/>HR / SpO2] --> ESP
  ESP -->|MQTT telemetry / alert / status| BROKER[Mosquitto]
  BROKER -->|MQTT.js subscriber| API[Node.js + Express API]
  API --> DB[(PostgreSQL)]
  WEB[React dashboard] -->|REST API + Socket.IO| API
```

## Luồng dữ liệu

1. Firmware profile thử nghiệm 0.6.2 lấy mẫu MPU6050 mục tiêu 5 Hz, có model PIF v2 dạng demo và hỗ trợ MAX30102 PPG, nút SOS, ngõ ra cảnh báo cùng pin ADC theo cấu hình phần cứng; OLED không thuộc prototype hiện tại. Cadence khớp metadata PIF v2 nhưng full-scale cảm biến nguồn chưa xác minh, dữ liệu FALL được diễn lại và inference trên board chưa xác nhận. Không dùng profile này làm thiết bị an toàn; SOS vật lý là đường khẩn cấp.
2. Firmware publish QoS 1 tới `eldercare/{device_id}/telemetry`; cảnh báo và trạng thái thiết bị dùng `eldercare/{device_id}/alert` và `eldercare/{device_id}/status`.
3. Node MQTT subscriber kiểm tra JSON/schema, lấy `device_id` theo topic, ghi reading/event trong PostgreSQL.
4. React nạp REST API ban đầu và nhận telemetry/cảnh báo/trạng thái qua Socket.IO; polling dự phòng chạy mỗi 15 giây.

## Cấu trúc backend

- `apps/api/src/app.ts`: middleware và REST route.
- `apps/api/src/mqtt/client.ts`: kết nối/reconnect/subscribe MQTT.
- `apps/api/src/domain/telemetry.ts`: validation Zod và enum activity.
- `apps/api/src/db/telemetry-repository.ts`: transaction và truy vấn ghi nhận.
- `database/migrations`: schema có index theo thiết bị/thời gian.

## Lưu ý thiết kế

- Mỗi bản ghi telemetry giữ payload JSONB để truy vết dữ liệu gốc trong quá trình làm đồ án; cần xác định retention nếu lưu liên tục ở production.
- Sự kiện té ngã trùng cùng thiết bị trong cửa sổ 30 giây được gộp để tránh dashboard bị ngập cảnh báo.
- Broker local yêu cầu username/password. Mật khẩu local không commit; dùng `software/.env`.
- REST dashboard có access token; API chỉ trả thiết bị đã gán cho người chăm sóc đó, còn admin được xem toàn hệ thống. Socket.IO cũng định tuyến telemetry theo chủ sở hữu thiết bị. HTTP ingestion thiết bị dùng `x-device-key`; MQTT dùng thông tin xác thực broker. Chỉ dùng secret cục bộ trong `.env`.
- PWA cache shell tĩnh; dashboard cần API/network để nhận cảnh báo mới. Web Notification chỉ hoạt động khi người dùng cấp quyền và trang đang chạy.
- `backend/` là prototype FastAPI/SQLite cũ; stack triển khai chính hiện tại nằm trong `software/`.
