# FallWatch software

Dashboard React + Vite, REST API Node.js/Express, PostgreSQL for telemetry/events, and MQTT.js subscriber for ESP32-S3 messages.

## Phạm vi bản đầu

- Một dashboard React responsive/PWA cho người chăm sóc, có thể thêm vào màn hình chính điện thoại.
- Trạng thái thiết bị, hoạt động, pin, nhịp tim/SpO₂ tham khảo.
- Biểu đồ 48 lần đo gần nhất, lịch sử sự kiện Fall/SOS và xác nhận cảnh báo.
- ESP32 gửi MQTT; HTTP endpoint tích hợp/debug cần device key.
- MQTT payload được kiểm tra bằng schema trước khi ghi vào PostgreSQL.
- Dữ liệu demo có tiền tố `demo-` và được đánh dấu mô phỏng trên dashboard.

Số đo HR/SpO₂ chỉ minh họa trong phạm vi nghiên cứu, không dùng chẩn đoán y tế. Tài khoản đầu tiên được tạo bằng lệnh bootstrap admin; người dùng cũng có thể tự đăng ký vai trò caregiver. Admin tạo và phân công thiết bị cho caregiver từ dashboard.

## Tình trạng AI / TinyML

Inference được thiết kế chạy trên ESP32-S3, không chạy trên backend. Trang Mô hình AI hiển thị riêng telemetry inference từ thiết bị và baseline huấn luyện offline. Profile thử nghiệm PIF v2 và firmware đều đặt MPU6050 ở 5 Hz; model có cửa sổ 2 giây/10 mẫu, còn MQTT preview gửi 1 Hz và không đại diện toàn bộ input model. Các metric là offline trên PIF v2, không phải metric phần cứng. Header `model_data.h` đã được export; inference chỉ được xác nhận sau khi nạp firmware và nhận telemetry model từ board. `demo:mqtt` tạo sự kiện FALL mô phỏng để thử pipeline, không phải kết quả suy luận.

Luồng bảng MPU6050 trực tiếp dùng topic MQTT riêng `/imu` ở QoS 0: firmware lấy mẫu mục tiêu 5 Hz và gửi mỗi mẫu thứ năm (nominal 1 Hz) qua Socket.IO. Dashboard giữ tối đa 100 mẫu trong bộ nhớ tab; các mẫu này không được ghi vào PostgreSQL. Telemetry `/telemetry` gửi snapshot 1 giây/lần dùng cho lịch sử và trạng thái thiết bị. Profile 5 Hz chỉ dành cho demo nghiên cứu và chưa được xác nhận an toàn.

API đọc báo cáo `tinyml/reports/generated/pif_v2_mpu6050.json` qua `GET /api/v1/tinyml/report`. Khi chạy native, đường dẫn mặc định được suy ra từ source tree. Có thể đặt `TINYML_REPORT_PATH` nếu báo cáo nằm ở vị trí khác. Container production không đóng gói bộ dữ liệu hoặc report đã sinh; nếu cần hiển thị baseline trong container, hãy mount report chỉ đọc và đặt biến này tới đúng file. Model demo PIF v2 hiện khớp profile firmware thử nghiệm MPU6050/waist/5 Hz và được export vào `firmware/fallwatch_mqtt/model_data.h`; đây chưa phải xác minh inference trên board, cũng chưa được kiểm chứng an toàn. Chỉ dùng dashboard như giao diện trình diễn cho đến khi flash board và xác nhận output thực.

## Kiến trúc source

```text
software/
├── apps/
│   ├── api/                 # Express, PostgreSQL repository, MQTT subscriber
│   └── dashboard/           # React + Vite
├── database/migrations/     # PostgreSQL schema/migrations
└── infra/                   # Docker Compose, Mosquitto config
```

## Yêu cầu máy phát triển

- Node.js 22.13 trở lên; khuyến nghị Node.js 24 LTS.
- npm được cài cùng Node.js.
- Docker Desktop để chạy PostgreSQL và Mosquitto từ Compose; hoặc cài hai dịch vụ riêng.

Vite hiện yêu cầu Node 20.19+ hoặc 22.12+ ([Vite](https://vite.dev/guide/)); ESLint 10 yêu cầu Node 20.19+, 22.13+ hoặc 24+; Express yêu cầu Node 18+ ([Express](https://expressjs.com/en/starter/installing/)).

Stack triển khai chính là `software/`. Thư mục `backend/` ở cấp repository là prototype FastAPI/SQLite cũ, không dùng trong luồng React/Node/PostgreSQL/MQTT hiện tại.

## Khởi chạy trên máy đã cài Node/npm và Docker

Từ thư mục `software/`:

```sh
cp .env.example .env
```

Đổi các giá trị mẫu trong `.env`: `POSTGRES_PASSWORD`, `MQTT_PASSWORD`, `JWT_SECRET`, `DEVICE_API_KEY`, `ADMIN_EMAIL`, và `ADMIN_PASSWORD`. `JWT_SECRET` và `DEVICE_API_KEY` phải dài ít nhất 32 ký tự; `MQTT_USERNAME` và `MQTT_PASSWORD` phải được cấu hình cùng nhau. Cập nhật cùng mật khẩu PostgreSQL trong `DATABASE_URL`. API kiểm tra cấu hình lúc khởi động và dừng với tên biến lỗi, không in giá trị bí mật.

```sh
docker compose --env-file .env -f infra/compose.yaml up -d
npm install
npm run db:migrate
npm run admin:bootstrap
npm run dev
```

Đăng nhập bằng `ADMIN_EMAIL` và `ADMIN_PASSWORD` đã cấu hình trong `software/.env` khi chạy `npm run admin:bootstrap`. Bootstrap chỉ tạo tài khoản nếu email chưa tồn tại; nếu đã có tài khoản, lệnh không đổi mật khẩu cũ. Các giá trị trong `.env.example` chỉ là ví dụ, không nhất thiết là thông tin đăng nhập đang dùng.

- Dashboard: `http://localhost:5173`
- API health: `http://localhost:4000/api/v1/health` (HTTP 200 khi PostgreSQL và MQTT đều sẵn sàng; HTTP 503 nếu thiếu một trong hai)

Để mở dashboard trên điện thoại trong lúc thử phần cứng, giữ máy tính và điện thoại cùng Wi-Fi, lấy IPv4 Wi-Fi của Mac bằng `ipconfig getifaddr en0`, rồi mở `http://<IP-vừa-lấy>:5173` trên điện thoại. Vite đã bind `0.0.0.0` và proxy `/api` + `/socket.io` về API local; nếu không truy cập được, kiểm tra firewall cho cổng 5173 và tắt client isolation của Wi-Fi. Địa chỉ HTTP qua IP LAN chỉ dùng để giám sát thử nghiệm, không cài được PWA; muốn cài app cần HTTPS theo mục production bên dưới.

PostgreSQL của Compose local chỉ bind vào `127.0.0.1` theo mặc định; API trong Docker vẫn truy cập database qua mạng nội bộ Compose. Chỉ đổi `POSTGRES_BIND_ADDRESS` nếu thực sự cần kết nối database từ máy khác.

Nếu PostgreSQL host port 5432 đã được tiến trình khác giữ, đổi `POSTGRES_PORT` trong `.env` (ví dụ 5433) và cập nhật cùng port trong `DATABASE_URL`; hai giá trị phải trùng nhau khi API chạy trực tiếp trên máy host.

Cổng MQTT host bind theo `MQTT_BIND_ADDRESS`: file `.env.example` đặt `0.0.0.0` để ESP32 cùng LAN kết nối được; đặt `127.0.0.1` nếu chỉ cần simulator chạy trên máy. Compose mặc định về `127.0.0.1` khi biến này không được đặt. Khi bind ra LAN, chỉ mở cổng 1883 trên mạng tin cậy và giới hạn bằng firewall.

Để phát dữ liệu giả lập qua MQTT, mở terminal thứ hai từ `software/` và chạy `npm run demo:mqtt`. `DEMO_DEVICE_ID`, nếu đặt, phải dùng namespace dành riêng `demo-*`; API từ chối telemetry có `source` không khớp namespace và suy ra nguồn SIMULATION cho alert/SOS trên topic demo. Dashboard đánh dấu các bản ghi này là mô phỏng; chương trình phát sự kiện FALL định kỳ. Dừng bằng `Ctrl+C`.

### Chạy PostgreSQL/Mosquitto native trên macOS

Nếu Docker Desktop chưa dùng được nhưng máy đã có `postgres`, `initdb`, `pg_ctl`, `psql`, `createdb`, `mosquitto` và `mosquitto_passwd` trong PATH, có thể chạy hạ tầng native. Từ thư mục `software/`:

```sh
npm run infra:native:start
npm run db:migrate
npm run admin:bootstrap
API_PORT=4001 npm run dev:api
```

Trong terminal khác, chạy dashboard proxy về API native:

```sh
VITE_API_PROXY_TARGET=http://127.0.0.1:4001 npm run dev --workspace @fallwatch/dashboard -- --port 5174
```

Hạ tầng lưu dữ liệu trong `.local/native-infra/` (đã loại khỏi Git). PostgreSQL chỉ bind loopback; broker bind theo `MQTT_BIND_ADDRESS` trong `.env`, cần `0.0.0.0` để ESP32 trong LAN kết nối. Chỉ dùng broker trên mạng tin cậy và không forward cổng 1883 ra Internet. Dừng bằng `npm run infra:native:stop`; database/broker data được giữ lại.

Trên iPhone, mở site qua HTTPS trong Safari → Share → Add to Home Screen; nút **Cài trên iPhone** trong dashboard nhắc các bước này. Trên Android/Chrome desktop, dùng **Cài app** khi trình duyệt hiển thị. PWA kèm icon PNG 180/192/512 và service worker lưu vỏ giao diện cùng tài nguyên tĩnh; REST API và Socket.IO luôn đi qua mạng để dữ liệu và realtime không bị cache cũ.

Để cài trên điện thoại thật, site cần HTTPS. `http://localhost:5173` chỉ là ngoại lệ secure-origin trên chính máy chạy trình duyệt; mở `http://<IP-LAN-máy-tính>:5173` trên điện thoại có thể dùng để xem giao diện nhưng không đủ điều kiện service worker/cài PWA. Bản production dùng Caddy trong `infra/compose.production.yaml`: cần domain trỏ tới máy chủ, cho phép truy cập cổng 80/443 để Caddy cấp TLS, đặt `SITE_DOMAIN` đúng trong `.env`, rồi mở `https://<SITE_DOMAIN>` trên điện thoại. Không dùng địa chỉ `fallwatch.example.com` mẫu.

Nút **Bật thông báo** cần quyền Notification và kết nối dashboard realtime đang mở. Khi có cảnh báo mới, PWA hiển thị system notification qua Service Worker; chạm thông báo sẽ mở thẳng trang Cảnh báo (kể cả khi app phải khởi chạy lại). Đây chưa phải push notification khi app đã đóng hoặc thiết bị mất mạng.

Dừng các dịch vụ: `docker compose --env-file .env -f infra/compose.yaml down`. Dữ liệu PostgreSQL được giữ trong Docker volume; thêm `-v` chỉ khi muốn xóa dữ liệu local.

## MQTT contract

The canonical payload, topic and V1 label definitions are maintained in [`apps/api/src/mqtt/CONTRACT.md`](apps/api/src/mqtt/CONTRACT.md). Firmware, API and simulator must follow that contract. V1 binary fall inference uses `prediction: NORMAL|FALL`; `activity` is a separate, optional multi-class activity label. `source` must distinguish `DEVICE` from `SIMULATION`.

```text
eldercare/{device_id}/telemetry
eldercare/{device_id}/alert
eldercare/{device_id}/status
```

Telemetry payload dùng JSON, thời gian ISO-8601 UTC:

```json
{
  "recorded_at": "2026-09-28T10:15:30.000Z",
  "activity": "WALKING",
  "fall_detected": false,
  "heart_rate": 78,
  "spo2": 98,
  "battery_percent": 82,
  "rssi": -61
}
```

`device_id` được lấy từ topic. Activity hợp lệ: `STANDING`, `WALKING`, `SITTING`, `LYING`, `FALL`, `UNKNOWN`. Cảnh báo gửi `type: FALL` hoặc `type: SOS`; trạng thái thiết bị gửi `status: ONLINE` hoặc `status: OFFLINE`.

```json
{ "type": "SOS", "message": "SOS button pressed", "recorded_at": "2026-09-28T10:15:30.000Z" }
```

Khi ESP32 nối cùng LAN với máy chạy broker, cấu hình địa chỉ LAN của máy đó trong firmware; `localhost` chỉ trỏ tới chính thiết bị đang chạy firmware. Hướng dẫn kết nối phần cứng và luồng dữ liệu thật nằm trong [firmware README](../firmware/fallwatch_mqtt/README.md). Dashboard ưu tiên thiết bị thật đang online, rồi lọc telemetry, cảnh báo và thống kê theo thiết bị được chọn. Firmware có đường đọc MPU6050, MAX30102, OLED, SOS, còi/rung và ADC pin; chỉ telemetry hợp lệ mới điền HR/SpO₂/pin, còn kết quả FALL vẫn UNKNOWN cho đến khi TinyML model thật được đánh giá và bật.

Firmware bridge nằm ở `../firmware/fallwatch_mqtt/`. Sketch đọc MPU6050 I²C, MAX30102, hiển thị OLED, gửi SOS qua Serial hoặc hai nút active-low tùy chọn, điều khiển LED/còi/rung và đọc pin qua ADC chia áp khi cấu hình. `activity` vẫn là `UNKNOWN` đến khi có TinyML model thật. Cài các thư viện Arduino theo `firmware/tools/install_arduino_libraries.sh`; đối chiếu GPIO, SDA/SCL, ADC và driver tải với board/mạch thật trước khi nối.

## Cấu hình production

`infra/compose.production.yaml` yêu cầu `POSTGRES_PASSWORD`, `MQTT_USERNAME`, `MQTT_PASSWORD`, `JWT_SECRET`, `DEVICE_API_KEY` và `SITE_DOMAIN` trong `software/.env`. Compose production mặc định bind MQTT vào `127.0.0.1`; file `.env.example` đặt `MQTT_BIND_ADDRESS=0.0.0.0` để thiết bị trong LAN truy cập broker, chỉ dùng trên mạng tin cậy và giới hạn truy cập cổng 1883 bằng firewall. MQTT hiện không mã hóa TLS, vì vậy cấu hình này chưa phù hợp mở broker trực tiếp ra Internet. `.dockerignore` loại `.env` và `node_modules` khỏi build context.

Web container phục vụ vỏ React tĩnh nên chỉ cần API process đã khởi động, không chờ broker MQTT đạt trạng thái healthy. Nhờ vậy dashboard vẫn mở được khi MQTT lỗi và có thể hiển thị trạng thái kết nối; endpoint health của API vẫn báo degraded cho monitoring.

Lệnh kiểm tra cấu hình production (không khởi động dịch vụ):

```sh
docker compose --env-file .env -f infra/compose.production.yaml config --quiet
```

Không dùng giá trị mẫu trong môi trường triển khai. Mật khẩu PostgreSQL được nhúng trong `DATABASE_URL` của Compose production; dùng ký tự URL-safe hoặc percent-encode ký tự đặc biệt.

Triển khai web/PWA có HTTPS:

1. Trỏ domain thật trong `SITE_DOMAIN` về máy chủ Docker; máy chủ phải nhận được kết nối từ Internet trên cổng 80/443 để Caddy cấp chứng chỉ TLS. Không dùng domain mẫu `fallwatch.example.com`.
2. Điền các secret production vào `software/.env`: mật khẩu PostgreSQL, MQTT username/password, `JWT_SECRET`, `DEVICE_API_KEY`, `SITE_DOMAIN`, `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`. Không đưa `.env` vào git hoặc gửi qua chat.
3. Kiểm tra cấu hình rồi build và chạy stack:

   ```sh
   docker compose --env-file .env -f infra/compose.production.yaml config --quiet
   docker compose --env-file .env -f infra/compose.production.yaml up -d --build
   ```

   Migration chạy trước API theo dependency Compose. Tạo admin trong chính database production bằng service công cụ (không chạy bootstrap CLI trên laptop, vì PostgreSQL không publish cổng ra host):

   ```sh
   docker compose --env-file .env -f infra/compose.production.yaml --profile tools run --rm admin-bootstrap
   ```

4. Chờ container healthy và kiểm tra `https://<SITE_DOMAIN>/api/v1/health` trả `status: ok`, `database: connected`, `mqtt.connected: true`. Mở `https://<SITE_DOMAIN>` trên điện thoại; Chrome Android có thể cài app từ menu/nút cài, Safari iOS dùng Share → Add to Home Screen.

Nếu ESP32 ở cùng LAN với máy chủ, đặt `MQTT_BIND_ADDRESS=0.0.0.0`, cấu hình `MQTT_HOST` thành IP LAN của máy chủ và chỉ cho phép kết nối cổng 1883 từ mạng tin cậy trên firewall. Không chuyển tiếp cổng MQTT 1883 ra Internet: broker hiện không dùng TLS. Đăng nhập dashboard qua `POST /api/v1/auth/login`; socket realtime cần access token trong `auth.token`.

## REST API

| Method | Endpoint | Mục đích |
|---|---|---|
| GET | `/api/v1/health` | Trạng thái API, PostgreSQL, MQTT |
| GET | `/api/v1/tinyml/report` | Metric huấn luyện offline và trạng thái tương thích model TinyML |
| POST | `/api/v1/auth/login` | Đăng nhập để nhận token |
| GET | `/api/v1/auth/me` | Người dùng hiện tại |
| GET, POST | `/api/v1/users` | Xem/tạo tài khoản (ADMIN) |
| PATCH | `/api/v1/users/:id/active` | Khóa/mở tài khoản (ADMIN) |
| GET, POST | `/api/v1/devices` | Danh sách/đăng ký thiết bị; caregiver có thể nhận thiết bị chưa gán |
| GET | `/api/v1/devices/latest` | Thiết bị hoạt động gần nhất |
| GET | `/api/v1/telemetry?limit=48` | Telemetry biểu đồ; cursor `before_recorded_at` + `before_id` dùng để tải lịch sử theo trang |
| GET | `/api/v1/activities` | Khoảng hoạt động TinyML |
| GET | `/api/v1/alerts` | Lịch sử cảnh báo |
| PATCH | `/api/v1/alerts/{id}/resolve` | Đánh dấu cảnh báo đã xử lý |
| GET | `/api/v1/statistics/overview` | Thống kê tổng quan |
| GET | `/api/v1/events?limit=50` | Danh sách FALL/SOS |
| POST | `/api/v1/telemetry` | HTTP ingestion cần `x-device-key` |

`backend/` ở cấp repository là prototype FastAPI/SQLite cũ; không dùng để chạy bản MVP React/Node/PostgreSQL/MQTT. Các hướng dẫn vận hành chính thức thuộc `software/`.

## Lộ trình đến 10/11/2026

| Giai đoạn | Mốc mục tiêu | Kết quả |
|---|---|---|
| Khung source + môi trường | 28/09–30/09 | Workspace, DB/broker local, React và API khởi chạy |
| DB/API + MQTT | 01/10–12/10 | Migration, xác thực payload, lưu FALL/SOS và kiểm tra simulator |
| Dashboard/PWA | 13/10–20/10 | Realtime, lịch sử, xác nhận cảnh báo, cài đặt mobile |
| Firmware bridge | 21/10–27/10 | MPU6050, SOS, Wi-Fi/MQTT trên board thật |
| Tích hợp và sửa lỗi | 28/10–05/11 | End-to-end qua MQTT với thiết bị thật |
| Dự phòng/bàn giao | 06/11–10/11 | Chốt bản demo, hướng dẫn vận hành, báo cáo và slide |

Mốc bàn giao theo yêu cầu là **10/11/2026**. Source có React dashboard/PWA, Node/Express API, PostgreSQL, MQTT subscriber, Socket.IO và firmware bridge; còn phải xác nhận build, luồng local và board thật trước hạn.

## Kiểm tra trước khi demo

Từ `software/`, chạy `npm run lint`, `npm test` và `npm run build`. Lint kiểm tra API/dashboard TypeScript, quy tắc Hooks của React và test source. Bộ kiểm thử dashboard xác minh dữ liệu theo thiết bị, trường hợp danh sách rỗng/thiết bị bị gỡ, lỗi telemetry và phản hồi cũ khi tải đồng thời hoặc kết thúc phiên. Các kiểm thử này không cần PostgreSQL/MQTT và không thay thế kiểm thử tích hợp.

Test phân trang telemetry với PostgreSQL thật được bật khi cung cấp `TEST_DATABASE_URL` trỏ tới database đã chạy migrations 001–006, ví dụ `TEST_DATABASE_URL=postgres://user:password@127.0.0.1:5432/fallwatch_test npm test`. Test tạo và xóa user/device riêng, nên chỉ dùng database kiểm thử dùng một lần.

Smoke test toàn luồng REST/MQTT/PostgreSQL/Socket.IO cần API, Mosquitto và PostgreSQL local đang chạy, migrations đã áp dụng, cùng tài khoản admin thử nghiệm. `API_PORT` phải trỏ đúng tới API instance đang chạy: dùng port mặc định 4000 nếu chạy `npm run dev`, hoặc thêm `API_PORT=4001` nếu đã khởi chạy native API theo lệnh ở trên. Ví dụ cho port 4001:

```sh
API_PORT=4001 FALLWATCH_E2E_ALLOW_WRITE=1 E2E_ADMIN_EMAIL=... E2E_ADMIN_PASSWORD=... npm run e2e:smoke --workspace @fallwatch/api
```

Script chỉ chấp nhận API chạy ở development/test và database/broker trên localhost; chỉ gửi `source=SIMULATION`, kiểm tra provenance khi đăng ký thiết bị, loại AI metric giả, idempotency cho REST/MQTT, từ chối source không hợp lệ và mô phỏng MQTT 3.1.1 Last Will retained khi client mất kết nối đột ngột. Script xóa các thiết bị test khỏi PostgreSQL sau khi hoàn thành. Không chạy smoke test này trên môi trường production.

Để kiểm tra toàn luồng sau khi chạy các lệnh khởi tạo ở trên:

1. Kiểm tra `docker info` chạy được và API `/api/v1/health` báo database connected, MQTT connected.
2. Đăng nhập admin, chạy `npm run demo:mqtt`, chọn thiết bị có tiền tố `demo-` và kiểm tra biểu đồ cập nhật.
3. Kiểm tra cảnh báo FALL do simulator phát, bấm xác nhận rồi tải lại để xác minh trạng thái đã lưu.
4. Khi có hai thiết bị, đổi lựa chọn nhanh và kiểm tra biểu đồ/IMU khớp mã thiết bị; đăng xuất rồi đăng nhập lại để kiểm tra dữ liệu phiên.
5. Dừng simulator và kiểm tra thiết bị chuyển ngoại tuyến; thử lại luồng SOS với firmware/nút SOS khi có board.

Nếu `docker info` báo không tìm thấy Docker socket, mở Docker Desktop và chờ engine sẵn sàng trước khi chạy Compose. Dữ liệu simulator chỉ dùng kiểm thử tích hợp, không dùng làm kết quả đánh giá TinyML.
