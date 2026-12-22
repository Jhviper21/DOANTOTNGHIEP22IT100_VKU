# Phần cứng FallWatch

## Cấu hình theo đề cương hiện tại

- ESP32-S3 N16R8 (16 MB Flash, 8 MB PSRAM) làm bộ xử lý biên.
- MPU6050 GY-521 qua I²C để lấy gia tốc và gyro cho Activity Recognition/Fall Detection.
- MAX30102 qua I²C để ước lượng nhịp tim và SpO₂ tham khảo.
- Nút SOS và active buzzer.
- Breadboard, dây Dupont và USB-C/power bank cho prototype.

Phần cứng phụ thuộc module thực tế. Trước khi đấu dây, xác nhận mã board, chân SDA/SCL, mức điện áp và cách cấp nguồn của từng module. Không đấu Li-Po trực tiếp vào chân 3V3 ESP32.

Ghi kết quả board thật theo từng bước trong [phiếu kiểm thử phần cứng](HARDWARE_VALIDATION.md); trạng thái ban đầu của phiếu là chưa thử.

## Đấu nối nguyên mẫu

![Block-style English wiring diagram matching the current firmware pin map](healthguard-wiring.png)

[Open the vector wiring diagram](healthguard-wiring.svg)

| Module | Kết nối | Lưu ý |
|---|---|---|
| MPU6050 GY-521 | VCC, GND, SDA, SCL | Bus riêng: SDA GPIO16, SCL GPIO17. Cấp 3.3 V nếu module hỗ trợ. Địa chỉ thường `0x68`, hoặc `0x69` khi AD0 được kéo cao. |
| MAX30102 | VIN/VCC, GND, SDA, SCL | Bus riêng: SDA GPIO10, SCL GPIO11. Kiểm tra breakout cụ thể có ổn áp/chuyển mức hay không; không mặc định module chịu được 5 V. Địa chỉ `0x57`. |
| Nút SOS | Một chân GPIO, chân còn lại GND | Firmware bật `INPUT_PULLUP`, nên cấu hình chân đúng trong `secrets.h`; không cấp 3.3 V vào GPIO qua nút. |
| LED báo | GPIO → điện trở hạn dòng → LED → GND | Cấu hình `FALL_ALERT_LED_PIN`; dùng điện trở nối tiếp phù hợp LED. |
| Còi active | Nguồn phù hợp → còi; transistor/MOSFET điều khiển từ GPIO | Cấu hình `FALL_ALERT_BUZZER_PIN`. Không cấp còi trực tiếp từ GPIO; thêm diode dập xung nếu tải có tính cảm. |
| Motor rung | Nguồn phù hợp → motor; transistor/MOSFET điều khiển từ GPIO | Cấu hình `FALL_ALERT_VIBRATOR_PIN`. Không kéo dòng motor qua GPIO; dùng diode bảo vệ với motor DC. |
| Đo pin Li-Po | Pin+ → điện trở trên → ADC → điện trở dưới → GND | Cấu hình `BATTERY_ADC_PIN` và `BATTERY_DIVIDER_RATIO`. Nối chung GND; điện áp tại ADC không được vượt giới hạn ESP32. Phần trăm hiện tại là ước tính tuyến tính và cần hiệu chuẩn. |

Ảnh board cho thấy GPIO16 và GPIO17 được đưa ra header. Chuyển MPU6050 sang GPIO16/17 vì trước đó bus GPIO8/9 không ổn định; MAX30102 giữ GPIO10/11. Bảng pin của [ESP32-S3-DevKitC-1 do Espressif công bố](https://docs.espressif.com/projects/esp-idf/en/v5.2.1/esp32s3/hw-reference/esp32s3/user-guide-devkitc-1.html) liệt kê GPIO16/17 là chân I/O; vẫn căn theo số in cạnh chân trên chính PCB, không suy luận theo vị trí lỗ breadboard. Board có kiểu dáng DevKitC nhưng chưa đọc được đầy đủ mã sản phẩm, nên kiểm tra lại chữ in trên PCB trước khi cấp nguồn.

### Pin map cho board trong ảnh

| Tín hiệu | GPIO đề nghị | Đấu nối |
|---|---:|---|
| MPU6050 SDA | GPIO16 | Nối riêng tới SDA của MPU6050 |
| MPU6050 SCL | GPIO17 | Nối riêng tới SCL của MPU6050 |
| MAX30102 SDA | GPIO10 | Nối riêng tới SDA của MAX30102 |
| MAX30102 SCL | GPIO11 | Nối riêng tới SCL của MAX30102 |
| Nút SOS | GPIO4 | Nút thường hở giữa GPIO4 và GND; firmware dùng `INPUT_PULLUP` |
| LED cảnh báo | GPIO5 | GPIO5 → điện trở 220–1kΩ → anode LED; cathode → GND |
| Còi active | GPIO6 | Điều khiển qua transistor; không nối tải còi trực tiếp vào GPIO |
| Motor rung | GPIO7 | Điều khiển qua MOSFET/transistor, nguồn riêng phù hợp và diode bảo vệ; không nối motor trực tiếp vào GPIO |
| ADC pin | Chưa gán | Để `BATTERY_ADC_PIN=-1` cho tới khi kiểm tra mạch chia áp và nguồn pin cụ thể |

Pin map mới đã đặt trong `firmware/fallwatch_mqtt/secrets.example.h` và `secrets.h` cục bộ: MPU6050 SDA=GPIO16/SCL=GPIO17. GPIO16/17 là chân I/O header theo pin table của ESP32-S3-DevKitC-1; xác nhận nhãn GPIO trên chính board trước khi cắm. Chưa lắp LED/còi/motor thì để chân output tương ứng là `-1` trong cấu hình riêng.

### Đấu theo thứ tự an toàn

1. Tắt USB và chưa nối pin Li-Po. Đấu MPU6050 GY-521: `VCC` → `3V3`, `GND` → `GND`, `SDA` → `GPIO16`, `SCL` → `GPIO17`, `AD0` → `GND` (địa chỉ `0x68`). Không cần nối chân `INT` cho firmware hiện tại.
2. Chỉ nối MAX30102 sau khi xác định chính xác breakout. Nối `SDA` → `GPIO10`, `SCL` → `GPIO11`, `GND` → GND chung. Chỉ nối `VIN/VCC` → `3V3` nếu tài liệu/nhãn breakout xác nhận hỗ trợ; IC MAX30102 trần cần nguồn lõi 1.8 V và nguồn LED riêng. Không mặc định cấp 5 V vào `VIN/VCC`.
3. Cấp nguồn board bằng USB-C. Nạp I²C scanner mới và xác nhận MPU6050 tại `0x68`/`0x69` trên bus GPIO16/17, MAX30102 tại `0x57` trên bus GPIO10/11. Bạn không dùng OLED nên không cần đấu màn hình.
4. Thử nút bằng GPIO4–GND. Với LED, còi và motor, nối đúng điện trở/driver như bảng; tất cả nguồn tín hiệu cần chung GND. Chưa lắp mạch pin/TP4056 cho tới khi xác nhận đúng sơ đồ mạch sạc, bảo vệ pin và bộ ổn áp/boost.

ESP32-S3 không chịu mức GPIO 5 V; giới hạn absolute maximum ở chân input là 3.6 V, không phải mức vận hành để nhắm tới. Ngắt nguồn USB trước khi thay dây. Tham khảo [datasheet ESP32-S3](https://documentation.espressif.com/esp32_s3_datasheet_en.pdf) và [datasheet MAX30102](https://www.analog.com/media/en/technical-documentation/data-sheets/MAX30102.pdf). Không đấu pin Li-Po/TP4056 cho tới khi xác nhận đúng mạch bảo vệ và ổn áp của module.

## Firmware ngoại vi

Sketch `firmware/fallwatch_mqtt` dùng thư viện Adafruit MPU6050 trên `Wire` (GPIO16/17), khởi tạo `0x68` rồi thử `0x69`. MAX30102 dùng `Wire1` (GPIO10/11). Hai cảm biến có bus riêng nhưng dùng chung GND và nguồn tương thích. Đặt các chân trong `secrets.h` theo `secrets.example.h`.

Firmware 0.6.5 giữ profile thử nghiệm dải gia tốc ±4 g, gyro ±500°/s, DLPF 5 Hz, sample-rate divisor 199 và vòng lấy mẫu mục tiêu 5 Hz. Cadence được ghép với timestamp quan sát được của PIF v2 để huấn luyện model demo; cần đo thực tế trên board. 5 Hz chưa được xác nhận an toàn cho phát hiện té ngã.

Adafruit trả gia tốc theo m/s² và gyro theo rad/s; firmware đổi gyro sang độ/giây cho API/dashboard. Bộ thu CSV ghi gia tốc theo g, gyro theo độ/giây và timestamp monotonic của board.

Firmware có driver cho MPU6050, MAX30102, OLED SSD1306 tùy chọn, tối đa hai nút SOS active-low, LED/còi/rung và ADC đo pin. OLED đã tắt trong `secrets.example.h`; build hiện tại không cần thư viện OLED. MAX30102 được dò độc lập trên bus `Wire1` nếu bật và lắp module. MPU6050 dùng GPIO16/17; MAX30102 dùng GPIO10/11; các chân cảnh báo dùng GPIO4–7; ADC pin vẫn tắt (`-1`). Khi chưa nối LED/còi/motor, đặt output chưa dùng về `-1` trong `secrets.h`.

MPU6050 dùng bus GPIO16/GPIO17 (`Wire`), còn MAX30102 dùng bus GPIO10/GPIO11 (`Wire1`). MAX30102 chạy cửa sổ PPG 4 giây ở hiệu dụng 25 Hz với thuật toán SparkFun/Maxim; chỉ gửi HR/SpO₂ khi thuật toán đánh dấu hợp lệ và mẫu còn mới dưới 10 giây. Đây là kết quả tham khảo, không dùng chẩn đoán y tế.

Đo pin cần mạch chia áp; ví dụ cấu hình giả định hai điện trở 100 kΩ (tỉ lệ 2:1), ADC GPIO và ngưỡng điện áp phải được hiệu chuẩn trong `secrets.h`. Không nối pin Li-Po trực tiếp vào ESP32. Còi và motor rung phải dùng transistor/driver phù hợp, không kéo tải trực tiếp từ GPIO. Xem [firmware README](../firmware/fallwatch_mqtt/README.md) để cấu hình. Firmware đã biên dịch; chưa xác minh ngoại vi hoặc chân trên mạch vật lý.
