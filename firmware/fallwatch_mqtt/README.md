# ESP32-S3 MQTT transport bridge

Sketch này kết nối ESP32-S3 → MPU6050/MAX30102 (không dùng OLED) → Wi-Fi → Mosquitto → Node.js → PostgreSQL/Socket.IO. Profile thử nghiệm khớp timestamp PIF v2 lấy MPU6050 mục tiêu 5 Hz; cửa sổ TinyML 2 giây có 10 mẫu, Serial CSV cũng phát ở 5 Hz. Telemetry lịch sử và luồng MQTT xem trước đều gửi snapshot 1 Hz (QoS 0 cho preview); preview chỉ nằm trong bộ đệm trình duyệt (tối đa 100 mẫu), không được ghi từng mẫu vào PostgreSQL. Phát hiện té ngã ở 5 Hz chưa được xác nhận an toàn và có thể bỏ lỡ chuyển động ngắn; không dùng làm thiết bị bảo vệ thực tế, giữ nút SOS vật lý làm đường khẩn cấp. MAX30102 chạy cửa sổ PPG 4 giây ở hiệu dụng 25 Hz; HR và SpO₂ chỉ gửi khi thuật toán báo hợp lệ và mẫu còn mới dưới 10 giây, nếu không trường tương ứng là `null`. Đây là kết quả tham khảo, không dùng chẩn đoán. Mẫu cấu hình dùng GPIO4 cho SOS, GPIO5/6/7 cho LED/còi/rung; ADC pin vẫn tắt.

Firmware 0.6.5 dùng hai FreeRTOS task: `FallWatchSensors` chạy MPU6050, MAX30102 và SOS theo chu kỳ scheduler 10 ms trên core 1; `FallWatchNetwork` chạy Wi-Fi/MQTT trên core 0. Queue độ dài 1 giữ telemetry mới nhất; queue SOS giữ sự kiện để network task gửi lại. Tần số lấy mẫu MPU6050 vẫn 5 Hz, còn preview MQTT 1 Hz; chu kỳ scheduler 10 ms không phải tần số cảm biến. Nếu không tạo được sensor task, Arduino loop chạy đường dự phòng.

Task tách biệt giúp network retry/PUBACK không trực tiếp chặn xử lý cảm biến, nhưng chưa chứng minh hệ thống ổn định khi chạy trên board. Nếu ESP32 báo brownout, kiểm tra nguồn/cáp USB và ngắt tải còi, motor rung, LED ngoài cùng cảm biến khi chẩn đoán; brownout là reset do điện áp nguồn tụt và không được khắc phục bằng cách tắt detector. Chỉ đấu còi/motor qua driver phù hợp, không cấp tải trực tiếp từ GPIO.

## Chuẩn bị trong Arduino IDE

1. Chọn board ESP32-S3 đúng với board thật. Bật **USB CDC On Boot** để sketch `Serial` hoạt động trên cổng USB CDC/JTAG; nếu tắt, có thể nạp thành công nhưng không thấy log của sketch ở cổng USB.
2. Cài các thư viện **ArduinoMqttClient**, **ArduinoJson 7**, **Adafruit MPU6050**, **Adafruit Unified Sensor**, **Adafruit BusIO** và **SparkFun MAX3010x** bằng Library Manager, hoặc chạy script cài bộ phiên bản đã kiểm tra vào thư mục riêng của dự án. GFX/SSD1306 không cần cài vì OLED đang tắt:

   ```sh
   ./firmware/tools/install_arduino_libraries.sh
   ```

   Script cài vào `firmware/.arduino/libraries`, không cần ghi vào Documents/Arduino. Build/upload script tự tìm thư viện tại đây. Nếu muốn bấm Verify trực tiếp trong Arduino IDE, đặt **Sketchbook location** trong Preferences thành `firmware/.arduino`; nếu giữ sketchbook mặc định, cài các thư viện đó qua IDE Library Manager.
3. Có thể Verify sketch mà chưa tạo `secrets.h`: firmware vào chế độ bring-up không mạng, đọc MPU6050 và in dòng `IMU,...` qua Serial; driver MAX30102 được biên dịch và khởi tạo nếu phát hiện module. OLED không được biên dịch/khởi tạo. Wi-Fi/MQTT không kết nối. Để tạo file mạng riêng, chạy từ thư mục gốc repository:

   ```sh
   python3 firmware/tools/configure_secrets.py
   ```

   Công cụ hỏi Wi-Fi/MQTT credentials trực tiếp trong terminal; mật khẩu không hiển thị, không nằm trong shell history và file sinh ra chỉ đọc/ghi được bởi tài khoản hiện tại. Dùng `--force` chỉ khi cần tạo lại `secrets.h` đã có. Không gửi file này qua chat.
4. Nhập `MQTT_HOST` là IPv4 LAN/hostname mà ESP32 truy cập được; công cụ từ chối `localhost`, loopback và wildcard. Username/password phải trùng cấu hình broker. Đặt `DEVICE_ID` duy nhất và không bắt đầu bằng `demo-`. File tạo ra kế thừa pin map trong `secrets.example.h` (MPU6050 SDA/SCL=16/17, MAX30102 SDA/SCL=10/11, SOS=4, cảnh báo=5/6/7); để output nào là `-1` nếu chưa đấu mạch tương ứng. Có thể sao chép `secrets.example.h` thủ công nếu muốn cấu hình bằng editor.
5. Sau khi xác nhận GPIO, cấu hình `SOS_BUTTON_PIN`/`SOS_BUTTON_PIN_2` cho nút active-low; nối nút giữa GPIO và GND. Cấu hình LED/còi/rung qua `FALL_ALERT_*_PIN`; motor/tải dòng cao phải dùng transistor/driver. Đo pin cần mạch chia áp và cấu hình `BATTERY_ADC_PIN`, `BATTERY_DIVIDER_RATIO`, `BATTERY_EMPTY_VOLTS`, `BATTERY_FULL_VOLTS`; không nối pin Li-Po trực tiếp vào ADC. Các GPIO/ADC để `-1` sẽ tắt. Nạp firmware, mở Serial Monitor ở 115200 baud.

Đã kiểm tra compile trước đó với ESP32 core 3.3.12 và các thư viện MPU6050, MQTT/JSON, MAX3010x cùng một số thư viện OLED. OLED hiện tắt nên build mới không yêu cầu GFX/SSD1306. Arduino CLI **không tự cài thư viện sketch khi compile**; cài chúng trước bằng Library Manager hoặc lệnh ở trên.

## Build kiểm tra bằng Arduino CLI

Sau khi cài ESP32 core 3.x và các thư viện ở trên, chạy `./firmware/tools/compile_arduino.sh` từ thư mục gốc dự án. Script kiểm tra trước các thư viện/header bắt buộc và báo lệnh cài nếu thiếu. Script mặc định dùng ESP32-S3 với Hardware CDC/JTAG, CDC bật lúc boot, flash 16 MB, OPI PSRAM và partition ứng dụng 3 MB; có thể chọn profile khác bằng biến `FALLWATCH_FQBN`. Nếu thư viện cài ở thư mục riêng, đặt `ARDUINO_LIBRARIES` tới thư mục đó. Khi chưa có `secrets.h`, sketch tự include `secrets.example.h` để biên dịch đường bring-up không mạng (MPU6050/MAX30102; OLED tắt); Wi-Fi/MQTT vẫn tắt và script không tạo hay xóa file cấu hình nào. Khi có `secrets.h`, firmware dùng cấu hình mạng trong file đó.

Có thể chạy kiểm thử host cho logic khoảng lấy mẫu mà không cần Arduino core/thư viện hoặc board: `./firmware/tools/test_firmware_logic.sh`. Script biên dịch test C++ vào thư mục tạm, kiểm tra ngưỡng khoảng trống và rollover của `millis()`, rồi tự dọn binary.

Để xác nhận ESP32 Arduino core đang cài còn compile/link được nhánh TFLite Micro mà không cần dataset/model thật, chạy `./firmware/tools/check_tflm_build.sh`. Script tạo một sketch và model header **không hợp lệ** trong thư mục tạm, bật cờ TinyML chỉ trong bản sao rồi compile/link; không sửa sketch đang dùng, không đọc `secrets.h` và không upload. Đây chỉ là kiểm tra dependency/API, không chứng minh model có thể suy luận.

## Nạp firmware vào ESP32-S3

Khi lần đầu kiểm tra cáp/USB Serial, có thể nạp sketch tối giản `firmware/bringup/bringup.ino` trước; sketch này không cần cảm biến, thư viện ngoài hoặc `secrets.h`. Đóng Serial Monitor để giải phóng cổng, xem cổng bằng `arduino-cli board list`, rồi chạy:

```sh
./firmware/tools/upload_bringup.sh /dev/cu.usbmodem11401
```

Thay cổng theo kết quả trên máy. Script compile, upload và verify theo cùng profile ESP32-S3 CDC đang dùng cho firmware chính; sau đó mở Serial Monitor ở 115200 baud và xác nhận chip cùng uptime hiển thị. Nếu chưa có cổng ESP32, kiểm tra cáp USB truyền dữ liệu, nhấn RESET hoặc vào bootloader theo hướng dẫn của đúng board rồi quét cổng lại.

Nếu sketch chính không thấy cảm biến I²C, có thể nạp scanner độc lập không cần thư viện ngoài. Scanner dò hai bus riêng: MPU6050 SDA/SCL GPIO16/17 và MAX30102 GPIO10/11. Đóng Serial Monitor rồi chạy:

```sh
arduino-cli compile --upload --verify --port /dev/cu.usbmodem11401 \
  --fqbn 'esp32:esp32:esp32s3:USBMode=hwcdc,CDCOnBoot=cdc,FlashSize=16M,PartitionScheme=app3M_fat9M_16MB,PSRAM=opi' \
  firmware/i2c_scanner
```

Mở Serial Monitor ở 115200 baud. Địa chỉ thường gặp: MPU6050 `0x68`/`0x69` trên bus GPIO16/17 và MAX30102 `0x57` trên bus GPIO10/11. Scanner chỉ báo thiết bị có ACK trên bus, không xác nhận cảm biến đo đúng.

Tạo `firmware/fallwatch_mqtt/secrets.h` từ `secrets.example.h`, điền Wi-Fi và MQTT thật, rồi đóng Serial Monitor để giải phóng cổng. Xem cổng bằng `arduino-cli board list` và nạp bằng:

```sh
./firmware/tools/upload_arduino.sh /dev/cu.usbmodem11401
```

Thay cổng theo kết quả `arduino-cli board list`. Script tự dùng bộ thư viện trong `firmware/.arduino/libraries`; nếu chưa có thư mục đó, đặt `ARDUINO_LIBRARIES` tới thư mục thư viện đã cài. Script từ chối chạy khi thiếu `secrets.h`, còn placeholder mẫu, cổng serial không tồn tại, hoặc Arduino CLI không nhận diện cổng đó là board ESP32; khi hợp lệ, Arduino CLI biên dịch, upload và verify theo profile ESP32-S3 mặc định. Không đưa `secrets.h` vào git.

## Luồng thử

- Khi Wi-Fi/MQTT kết nối, sketch gửi telemetry mỗi 5 giây tới `eldercare/{DEVICE_ID}/telemetry` bằng QoS 1. Mỗi payload mang `message_id` ổn định theo phiên khởi động và số thứ tự để backend loại bản tin gửi lại.
- Firmware cấu hình MQTT Last Will retained `OFFLINE`; khi kết nối bình thường, nó phát trạng thái `ONLINE` retained lên `eldercare/{DEVICE_ID}/status`. API ghi event online/offline khi nhận thay đổi trạng thái.
- Nhập chữ `S` trong Serial Monitor để thử SOS; hoặc nhấn nút vật lý nếu đã cấu hình `SOS_BUTTON_PIN`. Cả hai gửi tới `eldercare/{DEVICE_ID}/alert` với `event_id` duy nhất; nút SOS giữ nguyên ID khi firmware thử gửi lại.
- Với ArduinoMqttClient 0.1.8, QoS 1 `endMessage()` chờ PUBACK và trả thất bại khi timeout/mất kết nối; vì vậy nút SOS vật lý chỉ xóa sự kiện chờ sau broker acknowledgment. Xem [implementation của endMessage()](https://github.com/arduino-libraries/ArduinoMqttClient/blob/0.1.8/src/MqttClient.cpp#L196-L245).
- Với ArduinoMqttClient 0.1.8, QoS 1 `endMessage()` có thể chặn đến connection timeout 5 giây khi PUBACK không tới. Firmware xử lý Wi-Fi/MQTT trong FreeRTOS task riêng; Arduino loop tiếp tục lấy mẫu IMU và cập nhật ngoại vi. Telemetry dùng snapshot mới nhất qua queue một phần tử; SOS được xếp hàng tối đa bốn sự kiện và thử gửi lại khi cần. Tách task tránh việc chờ MQTT trực tiếp dừng lấy mẫu, nhưng vẫn phải đo khoảng cách mẫu trên board khi broker chậm/mất kết nối và kiểm tra lịch gửi SOS thực tế trước khi bật TinyML.
- Dashboard phải hiện thiết bị online, các trục gia tốc/gyro mới nhất, activity “Chưa xác định” và sự kiện SOS.

Backend, PostgreSQL và broker phải đang chạy trước khi thử. Serial Monitor báo nếu không tìm thấy MPU6050 tại địa chỉ I²C `0x68` hoặc `0x69`; kiểm tra nguồn, GND, SDA/SCL, chân AD0 và pinout board. Profile thử nghiệm firmware đặt ±4 g, ±500°/s, DLPF 5 Hz, sample-rate divisor 199 và lấy mẫu mục tiêu 5 Hz. Tần số thực phải được đo trên board; đây là đồng bộ cấu hình danh nghĩa với dữ liệu PIF, chưa phải cấu hình đã xác nhận an toàn. Driver Adafruit trả gia tốc m/s² và gyro rad/s; telemetry gửi gia tốc m/s² và gyro độ/giây. Mẫu cũ hơn 1 giây được gửi dưới dạng `null`; kết quả suy luận cũng bị gửi `null` nếu mẫu không còn mới. Khi đọc cảm biến lỗi, firmware bỏ cửa sổ TinyML đang tích lũy để không ghép mẫu qua khoảng mất tín hiệu; sau ba lỗi liên tiếp, nó thử khởi tạo lại MPU6050.

## Đưa dữ liệu thiết bị thật lên dashboard

1. Máy tính và ESP32 phải ở cùng mạng Wi-Fi/LAN. Trên macOS lấy IP Wi-Fi bằng `ipconfig getifaddr en0`; nếu không có kết quả, kiểm tra giao diện Wi-Fi trong System Settings. Mạng khách hoặc router bật client isolation có thể chặn kết nối thiết bị tới máy tính.
2. Khởi động PostgreSQL và Mosquitto. Với Docker Desktop đang chạy, từ `software/` chạy `docker compose --env-file .env -f infra/compose.yaml up -d`. Broker được cấu hình lắng nghe cổng TCP `1883` trên giao diện mạng và yêu cầu xác thực. Cho phép kết nối TCP 1883 trên firewall máy tính nếu hệ điều hành hỏi.
3. Sao chép `secrets.example.h` thành `secrets.h`; đặt `MQTT_HOST` thành IP LAN lấy ở bước 1, nhập thông tin Wi-Fi, rồi chép đúng username/password MQTT từ `software/.env`. Giữ `DEVICE_ID` ổn định và duy nhất. Không chia sẻ `secrets.h` hoặc file `.env`.
4. Nạp firmware 0.6.2 trở lên và để ESP32 kết nối. Mỗi giây thiết bị gửi snapshot MPU6050 qua `eldercare/{DEVICE_ID}/telemetry` để lưu lịch sử và một mẫu xem trước qua `eldercare/{DEVICE_ID}/imu` để dashboard vẽ bảng trực tiếp. Bên trong, firmware và Serial CSV dùng profile thử nghiệm 5 Hz để khớp PIF v2; một preview 1 Hz không đại diện đủ input của model. Thiết bị được chọn tự động khi xuất hiện telemetry. Nếu dùng caregiver thay vì admin, đăng nhập rồi vào **Thiết bị** để nhận/gán mã thiết bị đó cho tài khoản.
5. Dừng tiến trình `npm run demo:mqtt` bằng `Ctrl+C` khi muốn xem riêng thiết bị thật. Dashboard ưu tiên thiết bị thật đang online và lọc biểu đồ/cảnh báo/thống kê theo thiết bị đã chọn; dữ liệu `demo-*` vẫn được đánh dấu mô phỏng.

Firmware gửi gia tốc/gyro MPU6050; HR/SpO₂ MAX30102 và pin ADC chỉ có giá trị nếu ngoại vi được cấu hình và mẫu hợp lệ. `activity` vẫn là `UNKNOWN`, `fall_detected` luôn `false` khi TinyML tắt hoặc chưa có model. Khi model đã được xác minh và TinyML bật, FALL đầu tiên sau NORMAL tạo sự kiện với cooldown 30 giây. FALL/SOS kích hoạt LED/còi/rung đã cấu hình trong 10 giây; GPIO mặc định tắt. SOS không phụ thuộc TinyML.

## Thu CSV MPU6050 có nhãn

Sketch phát dòng `IMU,...` qua USB Serial ở tốc độ mục tiêu 5 Hz trong profile PIF v2. Dữ liệu giữ gia tốc theo g và gyro theo độ/giây; MQTT chỉ gửi một mẫu mỗi giây, vì vậy hãy dùng Serial CSV để thu input model. Firmware bỏ cửa sổ TinyML đang tích lũy nếu khoảng cách giữa hai mẫu vượt 500 ms (2,5 chu kỳ mục tiêu), đồng bộ với quy tắc tách đoạn của pipeline để không suy luận trên chuỗi bị đứt. Profile 5 Hz phục vụ demo nghiên cứu, chưa được kiểm chứng cho cảnh báo té ngã an toàn.

1. Cài Python 3 và pyserial: `python3 -m pip install -r firmware/tools/requirements.txt`.
2. Đóng Serial Monitor để giải phóng cổng, rồi ghi từng hoạt động thành một phiên riêng. Phiên `DEVICE` bắt buộc có mã người tham gia ẩn danh; collector không tự gán mã mặc định. Với `FIXTURE`, có thể bỏ qua mã này. Ví dụ trên macOS:

   ```sh
   python3 firmware/tools/collect_imu.py --port /dev/cu.usbmodem1101 --label NORMAL --source-kind DEVICE --placement wrist --participant-id participant-01 --duration 60 --output data/raw/imu.csv
   ```

   Trên Windows, thay cổng bằng `COM4` (đúng cổng trong Device Manager). Chạy lại lệnh với nhãn phù hợp cho mỗi phiên; các dòng được nối vào cùng CSV và có `session_id` riêng. CSV lưu thời điểm host nhận dòng (`timestamp_utc`) và thời gian monotonic từ board (`device_millis`).
3. Giữ nguyên vị trí và hướng đeo trong một phiên; ghi lại điều kiện thu thập trong nhật ký nghiên cứu. Dùng mã người tham gia ẩn danh, không ghi tên hay thông tin định danh.

Không yêu cầu bất kỳ người nào thực hiện động tác ngã để thu dữ liệu. V1 chỉ gán nhãn nhị phân `NORMAL`/`FALL`; dùng CSV công khai có giấy phép phù hợp hoặc fixture/mô hình cơ học được kiểm soát cho FALL. Collector hiện đọc serial trực tiếp từ board, chưa có chức năng replay CSV: collector chỉ cho chọn `DEVICE` hoặc `FIXTURE` và từ chối nhãn FALL trừ khi chọn `FIXTURE`. CSV nhập từ nguồn khác phải theo schema pipeline và có ghi nguồn/giấy phép riêng. Không trộn dữ liệu mô phỏng vào báo cáo đánh giá trên dữ liệu thật. Có thể thu hoạt động thường ngày an toàn cho nhãn NORMAL. Script chưa tự xác minh ground truth.

Đường inference TFLite Micro được tự bật khi có `model_data.h` và firmware sẽ từ chối compile nếu tần số model khác profile 5 Hz. Build trước đó đã kiểm tra nhánh TFLM trên ESP32-S3 Arduino core 3.3.12 bằng header compile-only, không dùng model hợp lệ và không xác nhận inference. Core có `esp-tflite-micro` 1.4.0, không cần cài thêm Arduino library. Model PIF v2 là prototype thử nghiệm; sau khi nạp cần xác nhận `prediction`, `model_version`, `confidence` và `inference_ms` từ board, đo RAM/Flash/latency và đánh giá bằng dữ liệu thiết bị. Khi chưa có board evidence, không xem kết quả dashboard là inference đã xác minh. 5 Hz chưa được kiểm chứng an toàn; nút SOS vật lý hoạt động độc lập.

MPU6050 dùng API và đơn vị đo của [Adafruit MPU6050 Arduino Library](https://github.com/adafruit/Adafruit_MPU6050); MQTT dùng `ArduinoMqttClient` ([API](https://github.com/arduino-libraries/ArduinoMqttClient/blob/master/src/MqttClient.h)); JSON dùng [ArduinoJson 7](https://arduinojson.org/v7/api/json/serializejson/), Wi-Fi dùng [Arduino-ESP32 Wi-Fi API](https://docs.espressif.com/projects/arduino-esp32/en/latest/api/wifi.html).
