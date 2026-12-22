# Wearable Fall Detection with TinyML

Đồ án xây dựng thiết bị đeo dùng ESP32-S3 và cảm biến IMU để nhận dạng hoạt động, phát hiện té ngã tại thiết bị và gửi cảnh báo qua Wi-Fi/MQTT.

## Phần cứng đã có trong firmware

- ESP32-S3 đọc gia tốc và gyro từ MPU6050 GY-521 qua I²C, phát telemetry qua Wi-Fi/MQTT.
- MAX30102 tùy chọn đo PPG; firmware chỉ gửi HR/SpO₂ khi thuật toán báo kết quả hợp lệ.
- Không dùng OLED trong prototype hiện tại.
- Nút SOS active-low (tối đa hai nút), LED, còi và motor rung có driver phần mềm; SOS gửi sự kiện MQTT và các ngõ ra cảnh báo chạy không chặn.
- ADC pin có hỗ trợ đọc qua mạch chia áp và hiển thị ước tính phần trăm; cần hiệu chuẩn với pin thực.
- Node.js nhận MQTT, lưu PostgreSQL và phát dữ liệu realtime tới React dashboard/PWA.
- SisFall baseline đã huấn luyện; TinyML trên firmware vẫn tắt vì baseline dùng cảm biến khác MPU6050. Chỉ bật sau khi có model đúng cảm biến và được xác minh trên ESP32-S3.

Các ngoại vi đã có mã nguồn không đồng nghĩa đã xác nhận trên mạch vật lý. GPIO nút/còi/rung/LED và ADC pin vẫn tắt mặc định; chọn chân theo đúng board, đấu mạch và tạo `secrets.h` như hướng dẫn tại [firmware README](firmware/fallwatch_mqtt/README.md) và [tài liệu phần cứng](docs/HARDWARE.md). HR/SpO₂ là chỉ số tham khảo, không dùng để chẩn đoán.

Các thông số nhịp tim/SpO₂ (nếu tích hợp) chỉ dùng để tham khảo trong mô hình, không dùng chẩn đoán y tế.

## Kiến trúc phần mềm mục tiêu

React dashboard → Node.js API → PostgreSQL; Node.js MQTT subscriber nhận dữ liệu ESP32-S3. Source stack mới được tạo trong `software/`.

## Cấu trúc hiện tại

- `firmware/`: firmware ESP32-S3.
- `tinyml/`: SisFall baseline và pipeline chuẩn bị/huấn luyện/xuất TFLite; model triển khai vẫn cần dữ liệu MPU6050 tương thích.
- `software/apps/dashboard/`: dashboard React responsive và PWA có thể cài trên điện thoại qua HTTPS.
- `backend/`: FastAPI, SQLite và dashboard web MVP.
- `software/`: React + Node.js + PostgreSQL + MQTT (kiến trúc triển khai chính).
- `docs/`: kế hoạch, kiến trúc và ghi chú thử nghiệm.

## Cách làm việc

Hoàn tất từng mốc nhỏ, ghi lại kết quả và lỗi trước khi chuyển bước. Mốc đầu tiên là xác nhận đúng board, cài môi trường và đọc được dữ liệu IMU ổn định.

## Tiến độ

Xem [kế hoạch triển khai](docs/ROADMAP.md).

Hướng dẫn stack React/Node/PostgreSQL/MQTT nằm tại [software/README.md](software/README.md). Bản MVP Python cũ vẫn được giữ để tham khảo trong [hướng dẫn API](docs/API.md).
