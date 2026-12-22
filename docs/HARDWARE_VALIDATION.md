# Phiếu kiểm thử phần cứng FallWatch

Dùng phiếu này khi nghiệm thu trên mạch thật. Chỉ đánh dấu **ĐẠT** khi đã quan sát trực tiếp kết quả; build thành công không thay thế kiểm thử trên board. Không ghi mật khẩu Wi-Fi/MQTT, tên người dùng thật hoặc thông tin sức khỏe định danh vào phiếu.

## Thông tin lần thử

| Mục | Ghi nhận |
|---|---|
| Ngày/giờ cập nhật phiếu | 22/12/2026; đã quan sát telemetry MPU6050/MAX30102 và TinyML trên Serial Monitor, còn cảnh báo brownout |
| Mã board in trên module/PCB | ESP32-S3 N16R8 theo phiên nạp đã ghi; ảnh/mã in trên PCB chưa lưu |
| Cổng serial | Arduino IDE `/dev/cu.usbmodem11401`, 115200 baud; đã thấy IMU CSV và MQTT publish |
| FQBN/profile Arduino | Arduino IDE: `ESP32S3 Dev Module`, USB CDC On Boot enabled, Flash 4 MB, partition mặc định (app tối đa 1.310.720 byte), PSRAM disabled |
| Phiên bản firmware | Sketch hiện tại trong IDE là 0.6.5; chưa lưu riêng trường firmware_version từ telemetry của board |
| Mã thiết bị (không phải `demo-*`) | `esp32s3-01` theo topic MQTT/status quan sát được |
| GPIO SDA/SCL và GPIO tùy chọn | MPU6050 SDA 16/SCL 17 và MAX30102 SDA 10/SCL 11 đã được firmware khởi tạo; SOS 4. LED/còi/rung 5/6/7 chưa nghiệm thu tải. |
| Ảnh board và dây nối | Chưa đính kèm |

## Nạp firmware TinyML 0.6.5

1. Đóng Serial Monitor trong Arduino IDE để giải phóng cổng; cắm ESP32-S3 bằng cáp USB có truyền dữ liệu.
2. Kiểm tra cổng bằng Arduino CLI:

   ```sh
   "/Applications/Arduino IDE.app/Contents/Resources/app/lib/backend/resources/arduino-cli" board list
   ```

   Cổng ESP32 thường có dạng `/dev/cu.usbmodem...`. Nếu chỉ thấy Bluetooth/debug-console, kiểm tra cáp, cổng USB và chế độ USB CDC On Boot.
3. Khi cổng xuất hiện, nạp và verify bằng script của dự án:

   ```sh
   ./firmware/tools/upload_arduino.sh /dev/cu.usbmodemNNNN
   ```

   Script dùng `firmware/fallwatch_mqtt/model_data.h` và `secrets.h` tại máy. Không gửi nội dung `secrets.h` lên chat.
4. Mở Serial Monitor ở 115200 baud sau khi upload. Cần thấy `TinyML model loaded`, `MPU6050 connected; configured for experimental 5 Hz PIF-compatible sampling` và các dòng `IMU,...`. Nếu thấy `TinyML model unavailable` hoặc `MPU6050 not found`, chưa xác nhận được inference/sensor.
5. Sau đó kiểm tra telemetry dashboard có `model_version`, `prediction`, `confidence` và `inference_ms`. Chỉ ghi nhận inference thật khi các trường này đến từ thiết bị; 5 Hz vẫn là profile demo chưa được kiểm chứng an toàn.

## Hạ tầng local chuẩn bị cho lần tích hợp

| Thành phần | Trạng thái hiện tại |
|---|---|
| PostgreSQL native | Lần xác minh 19/10: chạy trên `127.0.0.1:5433`, migrations 001–006 đã áp dụng; `npm run infra:native:status` ngày 20/12 xác nhận **đã dừng** |
| Mosquitto native | Lần xác minh 19/10: chạy có xác thực trên cổng `1883`, bind theo `MQTT_BIND_ADDRESS=0.0.0.0`; `npm run infra:native:status` ngày 20/12 xác nhận **đã dừng** |
| MQTT từ giao diện LAN | Authenticated MQTT 5 + QoS 1 ping trên `192.168.0.102:1883` đạt ngày 19/10; topic healthcheck ngoài namespace device; phải chạy lại sau khi broker được khởi động |
| API thật | Lần xác minh 19/10: `http://127.0.0.1:4001`, health báo database/MQTT connected; kiểm tra ngày 20/12 không kết nối được, API đang dừng |
| Dashboard dùng DB/MQTT native | Lần xác minh 19/10: `http://192.168.0.102:5174`, proxy từ LAN host đạt; ngày 20/12 không có dev server tại cổng 5174; chưa thử bằng điện thoại |
| MQTT_HOST cần nhập cho firmware | `192.168.0.102` là IP ở lần kiểm tra 19/10, không dùng lại nếu chưa xác minh; dò bằng `ipconfig getifaddr en0` vào ngày thử |
| Dữ liệu | Có PIF v2 public baseline và model demo 5 Hz; chưa có CSV do board của dự án thu để đối chiếu |
| ESP32 serial / `secrets.h` | Serial hiện có IMU samples và MQTT telemetry publish; `secrets.h` vẫn là cấu hình riêng, không ghi credentials vào phiếu |

Docker Desktop trên máy không khởi chạy được, nên stack đang dùng PostgreSQL/Mosquitto native. Khi cần khởi động lại hạ tầng, từ `software/` chạy `npm run infra:native:start`; kiểm tra bằng `npm run infra:native:status`. API/dashboard dev server có thể cần khởi động lại riêng.

## Trình tự kiểm tra

| Bước | Kiểm tra | Kết quả | Bằng chứng / lỗi |
|---|---|---|---|
| 1 | Chỉ nối USB dữ liệu; nạp `firmware/bringup/bringup.ino` bằng `./firmware/tools/upload_bringup.sh <cổng>` | Chưa thử | Serial 115200 baud in chip và uptime? |
| 2 | Ngắt nguồn rồi nối MPU6050; nếu firmware chưa nhận, nạp `firmware/i2c_scanner/i2c_scanner.ino` theo `firmware/i2c_scanner/README.md` | Đạt một phần qua firmware chính | Serial có `IMU,...` và firmware bắt đầu MPU trên GPIO16/17. Scanner trước đó báo ACK giả 112 địa chỉ khi bus nối; chưa dùng kết quả scanner đó làm bằng chứng nhận diện |
| 3 | Nạp firmware sensor-only | Đạt một phần bằng firmware tích hợp | Serial báo `TinyML model loaded`, MAX30102 kết nối, sensor task và network task khởi động; đây không phải bản sensor-only |
| 4 | Đo thời gian lấy mẫu và quan sát trục khi xoay nhẹ board | Đạt một phần | Timestamp IMU tăng khoảng 200 ms giữa một số mẫu quan sát được, tương ứng profile danh nghĩa 5 Hz; chưa thực hiện phép đo dài hoặc đánh giá an toàn/ngưỡng TinyML |
| 5 | OLED SSD1306 | Không thuộc prototype hiện tại | Không cần đấu hoặc kiểm tra |
| 6 | Nối MAX30102 trên bus I²C riêng GPIO10/11 | Đạt một phần | Serial báo `MAX30102 connected; PPG sampling at 25 Hz effective`; dashboard có HR tham khảo nhưng chưa có SpO₂ hợp lệ |
| 7 | Nối nút SOS sau khi xác nhận GPIO; nhấn thử khi MQTT hoạt động | Chưa thử | Có một cảnh báo SOS duy nhất trong dashboard? |
| 8 | Kiểm tra LED/còi/motor chỉ với driver điện phù hợp | Chưa thử | Cảnh báo cục bộ có chạy; không cấp tải trực tiếp từ GPIO? |
| 9 | Nếu có đo pin: lắp mạch chia áp, xác nhận điện áp tại ADC an toàn và hiệu chuẩn | Chưa thử | Không nối Li-Po trực tiếp vào ADC; phần trăm hiện là ước tính |
| 10 | Khởi động PostgreSQL, Mosquitto và API; nạp firmware có `secrets.h` cấu hình thật | Chưa thử | Wi-Fi/MQTT connected; broker/API health sẵn sàng? Ghi log `IMU` và kiểm tra gap theo profile 5 Hz (ngưỡng 500 ms) khi publish QoS 1 hoặc broker ngắt; kiểm tra SOS được gửi/ACK sau khi kết nối lại. |
| 11 | Chờ telemetry thiết bị thật trên app | Đạt một phần | Dashboard hiển thị IMU và HR cho `esp32s3-01`; Serial có MQTT publish. App nhận nhãn FALL và cảnh báo, nhưng chưa xác nhận độ chính xác hoặc tình huống té ngã thật |
| 12 | Ngắt nguồn/đưa thiết bị offline có kiểm soát | Chưa thử | MQTT Last Will cập nhật thiết bị thành `OFFLINE`? |

## Kết luận lần thử

- Trạng thái tổng thể: **ĐÃ KIỂM TRA MỘT PHẦN; CHƯA NGHIỆM THU ĐỘ ỔN ĐỊNH VÀ ĐỘ CHÍNH XÁC TÉ NGÃ**.
- Bằng chứng hiện có từ Serial Monitor: `TinyML model loaded`; firmware khởi tạo MPU6050 GPIO16/17 và MAX30102 GPIO10/11; có dòng IMU cách nhau khoảng 200 ms và MQTT publish telemetry. Dashboard hiển thị dữ liệu thiết bị và một số cảnh báo FALL. Điều này xác nhận luồng chạy và output do thiết bị báo, không xác nhận model chính xác hoặc sự kiện là té ngã thật.
- Firmware 0.6.4 (FreeRTOS tasks) compile theo cấu hình IDE 4 MB/default partition/PSRAM disabled đạt: 1.014.117 byte app trong giới hạn 1.310.720 byte; RAM toàn cục 51.072 byte. Đây là kết quả compile, chưa đo stack/heap/TFLM arena hoặc xác nhận suy luận khi chạy.
- Log ngày 21/12 có `Brownout detector was triggered`, Wi-Fi bị cấu hình lại khi đang kết nối rồi `StoreProhibited`; firmware 0.6.3/0.6.4 chỉ compile ở thời điểm ghi nhận đó. Log board ngày 22/12 tiếp tục có brownout warning và ESP-ROM boot, nên nguồn/độ ổn định vẫn cần kiểm tra thật. Chưa đủ ELF khớp với panic cũ để kết luận nguyên nhân chính xác.
- I²C scanner trước đó báo ACK giả 112 địa chỉ khi nối MPU; khi tháo cảm biến thì bus báo không thiết bị. Firmware tích hợp hiện đọc được IMU trên GPIO16/17 và MAX30102 trên GPIO10/11. Nếu chẩn đoán lại bus, xác nhận bằng mẫu IMU thực thay vì xem số ACK bất thường là địa chỉ sensor.
- Compile firmware 0.6.5 đạt với cấu hình ESP32-S3 4 MB/default partition/PSRAM disabled: 1.014.117 byte app, 51.072 byte RAM toàn cục. I²C scanner cũng compile đạt: 321.466 byte app, 23.704 byte RAM toàn cục. Kết quả build không thay thế các phép đo độ ổn định hoặc độ chính xác nêu trên.
- Serial ghi `E BOD: Brownout detector was triggered` rồi có log ESP-ROM khởi động lại; chưa rõ nguồn gây sụt áp. Thử cáp/cổng USB ổn định và tháo còi, motor, LED/tải ngoài; không tắt brownout detector. Chưa xác nhận board chạy ổn định liên tục sau thay đổi nguồn.
- Mục chưa xác nhận: SpO₂ hợp lệ từ MAX30102, thao tác SOS/còi/rung/LED, thời gian chạy liên tục, và độ chính xác/false-positive của model trên dữ liệu gán nhãn từ cảm biến đích. OLED không thuộc prototype.
- TinyML đã báo model loaded và thiết bị đã phát output FALL trong dashboard; **chưa nghiệm thu độ chính xác và an toàn phát hiện té ngã**. Không dùng cảnh báo thử nghiệm để thay giám sát trực tiếp hoặc đường SOS vật lý.

## Lưu ý an toàn và dữ liệu

- Xác nhận đúng mã board và nhãn GPIO trước khi đặt chân trong `secrets.h`; không dựa trên vị trí chân header hoặc pinout của biến thể khác.
- Luôn ngắt nguồn USB/pin trước khi thay dây. Dùng chung GND. Kiểm tra module I²C có tương thích 3.3 V; không để pull-up SDA/SCL lên 5 V.
- Còi và motor phải qua transistor/MOSFET/driver phù hợp. Mạch pin phải có chia áp và không vượt giới hạn ADC.
- Wi-Fi/MQTT chạy trong FreeRTOS task riêng để chờ PUBACK không trực tiếp chặn vòng lấy mẫu. Vẫn phải xác nhận không có gap IMU >50 ms trên board khi kết nối broker, mất broker và gửi lại SOS trước khi bật TinyML.
- HR/SpO₂ chỉ để tham khảo, không dùng chẩn đoán. Không yêu cầu người thử thực hiện động tác ngã.
- Che thông tin nhạy cảm trong ảnh/log gửi hỗ trợ; không gửi `secrets.h` hay `software/.env`.
