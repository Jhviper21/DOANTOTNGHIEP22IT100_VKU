# TinyML cho MPU6050

Pipeline này nhận CSV do `firmware/tools/collect_imu.py` ghi, chia dữ liệu theo phiên thu, tạo cửa sổ 2 giây theo tần số cấu hình, so sánh cây quyết định trên đặc trưng với MLP và CNN 1D, rồi xuất báo cáo cùng model TFLite. Profile PIF v2 thử nghiệm dùng 5 Hz (10 mẫu/cửa sổ); firmware profile phải cùng tần số mới biên dịch được.

## Chuẩn bị môi trường

Nên dùng Python 3.11 hoặc 3.12 cho TensorFlow Lite:

```bash
python3.11 -m venv tinyml/.venv
tinyml/.venv/bin/python -m pip install -r tinyml/requirements.txt
source tinyml/.venv/bin/activate
```

## Thu dữ liệu thật

Nạp firmware `firmware/fallwatch_mqtt/fallwatch_mqtt.ino` lên ESP32-S3 rồi ghi mỗi phiên vào cùng CSV. Một lần chạy collector tương ứng với một `session_id`; dùng nhiều phiên tách biệt cho từng nhãn và người tham gia. Phải khai báo `--placement` theo vị trí đeo thật; collector không tự gán vị trí mặc định. Ví dụ:

Với cấu hình đeo ở cạp/lưng quần, dùng `--placement waist` cho mọi session và cấu hình `tinyml/config/waist_mpu6050.json` khi chuẩn bị/train để model không bị chặn xuất firmware vì cấu hình mặc định là `wrist`. Gắn cảm biến chắc chắn, giữ cùng hướng trục trong mọi phiên. Ví dụ macOS:

```bash
python firmware/tools/collect_imu.py --port /dev/cu.usbmodem1101 --label NORMAL --source-kind DEVICE --participant-id p01 --placement waist --duration 60 --output tinyml/data/raw/imu.csv
python tinyml/src/prepare_dataset.py --csv tinyml/data/raw/imu.csv --config tinyml/config/waist_mpu6050.json
python tinyml/src/train_models.py --config tinyml/config/waist_mpu6050.json
```

Trên Windows, thay cổng bằng `COM4` (xem Device Manager). Nếu thực tế đeo ở vị trí khác, thay `--placement` cho đúng và đặt `deployment_placement` trong file cấu hình train trùng chính xác; không khai sai vị trí để ép xuất model.

V1 dùng nhãn nhị phân `NORMAL` và `FALL`. `NORMAL` bao gồm các hoạt động thường ngày an toàn. Không yêu cầu bất kỳ người nào thực hiện động tác ngã để thu dữ liệu FALL; dùng dataset công khai có giấy phép hoặc fixture/mô hình cơ học được kiểm soát. Ghi nguồn và phương pháp tạo dữ liệu cho mỗi session; chỉ báo cáo kết quả trên tập đánh giá có nguồn gốc xác minh được. Collector serial chỉ hỗ trợ ghi trực tiếp từ board, yêu cầu mã `--participant-id` ẩn danh cho phiên `DEVICE`, và FALL yêu cầu `--source-kind FIXTURE`; dữ liệu public/replay phải được nhập theo CSV schema, không giả làm phiên thu từ device. Các nhãn hoạt động chi tiết có thể được mở rộng sau khi V1 ổn định.

Collector đọc serial trực tiếp từ board, chưa có chức năng replay file. Không gắn nhãn FALL cho đoạn nằm yên hoặc tạo dữ liệu giả để lấp tập dữ liệu. Cần ít nhất ba session độc lập cho mỗi lớp do cấu hình chia train/validation/test theo session.

Collector lưu gia tốc theo g, gyro theo độ/giây, cùng `device_millis` từ ESP32; dòng IMU sai cấu trúc, timestamp ngoài miền uint32 hoặc channel NaN/Inf bị loại và đếm trong kết quả phiên thu. Collector cũng báo tần số ước lượng bên trong các đoạn liên tục, số khoảng trống trên 500 ms, khoảng lớn nhất và timestamp trùng; xem các giá trị này trước khi đưa session vào huấn luyện. `source_kind` là khai báo của người vận hành (`DEVICE`, `PUBLIC_DATASET`, `REPLAY`, `FIXTURE`), không phải xác minh tự động; ghi thêm trích dẫn/giấy phép và quy trình vào nhật ký dữ liệu. Profile 5 Hz cần 10 mẫu cho mỗi cửa sổ 2 giây. Các hàng có thay đổi nhãn, timestamp trùng/đảo hoặc khoảng trống quá 500 ms (2,5 chu kỳ) sẽ bắt đầu đoạn mới. Pipeline giữ thứ tự ghi từ CSV, xử lý wrap/reset đồng hồ ESP32, nội suy tuyến tính về lưới 5 Hz đều; nếu median của chu kỳ lấy mẫu lệch quá ±10% so với mục tiêu thì dừng với lỗi session cụ thể thay vì tạo cửa sổ sai thời lượng. Ngưỡng này và phương pháp nội suy được ghi trong `metadata.json`.

## Nhập baseline SisFall công khai

SisFall là bộ dữ liệu công khai theo bài báo gốc CC BY 4.0, ghi cảm biến ở vị trí thắt lưng với tần số 200 Hz. Các lần té trong bộ dữ liệu là hoạt động được diễn lại; chúng không đại diện cho té ngã tự phát. V1 importer chỉ dùng accelerometer ADXL345 (ba cột đầu) và gyroscope ITG3200 (ba cột cuối), đổi đơn vị sang g và độ/giây, lọc FIR chống alias rồi giảm mẫu 200→50 Hz. Ba cột MMA8451Q ở giữa được bỏ qua. Mỗi file vẫn là một session; split train/validation/test theo `participant_id` để không chia cửa sổ cùng người sang nhiều tập.

Tải SisFall từ tài liệu/bản phân phối được phép sử dụng, giữ nguyên các thư mục chủ thể (`SA01/`, `SE01/`...) và file nguồn. Archive dùng cho lần huấn luyện baseline ngày 20/12/2026 lấy từ [bản mirror Hugging Face](https://huggingface.co/datasets/Algo-rythmic/Sisfall_Dataset); SHA-256 `7f0dd1583e39fee0f402a6855976eb12517f7eaecdacce871d5b3421793ad665`. Không đưa archive, dữ liệu raw hoặc dữ liệu processed vào Git. Chọn một tập chủ thể nhỏ trước vì preprocessing tạo CSV lớn:

```bash
python tinyml/src/import_sisfall.py \
  --input /path/to/SisFall \
  --subjects SA01,SA02,SA03,SA04,SA05,SA06 \
  --output tinyml/data/raw/sisfall_imu.csv
python tinyml/src/prepare_dataset.py \
  --csv tinyml/data/raw/sisfall_imu.csv \
  --config tinyml/config/sisfall.json
python tinyml/src/train_models.py --config tinyml/config/sisfall.json
```

Importer ghi manifest cạnh CSV với citation, license, chủ thể, số phiên, đơn vị, filter và giới hạn dữ liệu. Nguồn tham khảo: [Sucerquia et al., *SisFall: A Fall and Movement Dataset*](https://doi.org/10.3390/s17010198), CC BY 4.0. Trainer chỉ xuất header firmware khi metadata của toàn bộ dữ liệu khớp cả `deployment_placement`, `deployment_sensor_model` và tần số lấy mẫu triển khai. SisFall dùng vị trí eo phù hợp cấu hình hiện tại nhưng cảm biến ADXL345/ITG3200 khác MPU6050, nên đây chỉ là baseline nghiên cứu và **không thể xuất header cho firmware**. Không dùng metric SisFall để tuyên bố hiệu năng trên MPU6050 hoặc người cao tuổi.

## Nhập PIF v2 có MPU6050

[PIF v2 trên Mendeley Data](https://data.mendeley.com/datasets/phb9y6cp5c/2) được trang dữ liệu cấp phép CC BY 4.0. Bài báo mô tả 27 người tham gia, thiết bị MPU6050 đeo ở eo, 7 hoạt động thường ngày và 8 hoạt động té được diễn lại; bài báo nêu tần số lấy mẫu 10 Hz ([Kaur et al., 2024](https://doi.org/10.1016/j.procs.2024.04.120)). Trong 54 CSV đã tải, cột `Datetime` có trung vị khoảng cách mẫu 0,2 giây (5 Hz). Pipeline giữ timestamp trong CSV và huấn luyện baseline ở 5 Hz, không tạo thêm mẫu để ép thành 10 Hz. Firmware profile 0.6.2 cũng được đặt mục tiêu 5 Hz để khớp cadence quan sát được. Đây là tương thích cấu hình thử nghiệm, không chứng minh an toàn hoặc hiệu năng thực tế; nghiên cứu về wearable fall detection báo 15–20 Hz có thể phù hợp hơn ([Measurement, 2022](https://www.sciencedirect.com/science/article/pii/S0263224122002226)), và dữ liệu 6,25 Hz có thể bỏ mất chi tiết pha trước va chạm ([PMC6603555](https://pmc.ncbi.nlm.nih.gov/articles/PMC6603555/)).

Tải `Download All` từ trang Mendeley, giải nén vào `tinyml/data/raw/PIFv2/`. Importer chỉ đọc các CSV có sáu trục IMU và nhãn; bỏ qua `Participants.xlsx`, thông tin nhân khẩu học/y tế và các kênh sinh lý. Các nhãn có chữ `Fall` được gom thành `FALL`, còn hoạt động thường ngày thành `NORMAL`. Việc chia train/validation/test theo `participant_id` tránh đưa phiên của cùng người vào nhiều tập.

Bài báo không nêu rõ thang đo full-scale đã cấu hình cho MPU6050 trong từng recording. Trong CSV mẫu, vector gia tốc có độ lớn gần 1 khi ngồi yên và gyro có dải hợp lý theo độ/giây; baseline dưới đây vì vậy dùng g và dps theo suy luận từ số liệu. Đây chưa phải xác nhận cấu hình full-scale gốc. Nếu CSV khác đơn vị hoặc là raw counts, chỉ nhập đúng độ nhạy đã xác minh từ cấu hình nguồn.

Ví dụ nếu CSV đã lưu gia tốc theo g và gyro theo độ/giây:

```bash
python tinyml/src/import_pif_v2.py \
  --input tinyml/data/raw/PIFv2 \
  --accel-unit g --gyro-unit dps \
  --output tinyml/data/raw/pif_v2_mpu6050.csv
python tinyml/src/prepare_dataset.py \
  --csv tinyml/data/raw/pif_v2_mpu6050.csv \
  --config tinyml/config/pif_v2_mpu6050.json \
  --output tinyml/data/processed/pif_v2_mpu6050
python tinyml/src/train_models.py \
  --config tinyml/config/pif_v2_mpu6050.json \
  --data tinyml/data/processed/pif_v2_mpu6050/dataset.npz \
  --metadata tinyml/data/processed/pif_v2_mpu6050/metadata.json \
  --artifacts tinyml/artifacts/pif_v2_mpu6050 \
  --firmware-header firmware/fallwatch_mqtt/model_data.h \
  --report tinyml/reports/generated/pif_v2_mpu6050.json
```

Nếu dữ liệu là counts, ví dụ lệnh phải được bổ sung `--accel-unit counts --gyro-unit counts --accel-lsb-per-g <độ_nhạy_đã_xác_minh> --gyro-lsb-per-dps <độ_nhạy_đã_xác_minh>`. Cấu hình PIF đặt cả huấn luyện và firmware profile ở 5 Hz; exporter ghi `FALLWATCH_MODEL_SAMPLE_RATE_HZ` vào header, firmware có `static_assert` chặn model lệch cadence. Không nội suy PIF lên 10/50 Hz để mô tả thành dữ liệu đo ở tần số cao hơn. PIF có thể tạo artifact cho profile thử nghiệm, nhưng dải full-scale gốc chưa được công bố và FALL là hoạt động diễn lại; model chưa được xác nhận trên board hay an toàn trong thực tế.

Kết quả baseline hiện tại dùng split theo người tham gia, MLP được chọn theo validation F1 của lớp FALL. Trên 1.133 cửa sổ test, TFLite float32 với argmax đạt accuracy 91,62%, FALL precision 95,37%, recall 88,58%, F1 91,85% (69 FALL bị bỏ sót và 26 NORMAL báo nhầm). TFLite full INT8 đạt accuracy 91,62%, FALL F1 91,83%; dung lượng giảm từ 13.252 xuống 7.328 byte (44,7%). Ngưỡng 0,63 được chọn chỉ từ validation để tối đa FALL F1; tại ngưỡng này test recall là 85,10% (90/604 FALL bị bỏ sót). Ngưỡng firmware 0,80 cho test recall 80,63% (117/604 FALL bị bỏ sót). Đây là đánh giá offline trên dataset public với cửa sổ 2 giây/10 mẫu ở 5 Hz; không đại diện kết quả chạy trên ESP32-S3. Chênh lệch INT8 so với float32 chỉ khoảng -0,014 điểm phần trăm FALL F1 ở argmax trong lần chạy này.

### Dataset cổ tay được rà soát cho lần huấn luyện tiếp theo

- [BITS-2](https://zenodo.org/records/10013090) gần với thiết bị hơn về vị trí và họ cảm biến: bài báo mô tả thiết bị đeo cổ tay trái dùng MPU6500, 41 người tham gia, 16 ADL và 8 kiểu FALL; cảm biến chuyển động lấy mẫu 20 Hz. MPU6500 không phải MPU6050 và cadence 20 Hz khác profile thử nghiệm 5 Hz; dữ liệu này chỉ nên dùng làm baseline/chuyển giao miền sau khi kiểm tra schema và khả năng tương thích. Metadata quyền của bản ghi Zenodo hiện không nêu rõ license cho file dữ liệu; license CC BY của bài báo **không được mặc định xem là license của dataset**. Xác minh quyền dùng dữ liệu trước khi tải/chia sẻ hoặc đưa vào báo cáo.
- [WEDA-FALL](https://github.com/joaojtmarques/WEDA-FALL) ghi dữ liệu cổ tay bằng Fitbit Sense ở 50 Hz, có người lớn tuổi nhưng nhóm này chỉ thực hiện ADL an toàn, không thực hiện FALL. Do cảm biến/đơn vị khác MPU6050, cadence khác profile thử nghiệm 5 Hz và repository không kèm tuyên bố license rõ ràng, chưa dùng làm nguồn để xuất model firmware hay báo metric thiết bị.

Các nguồn này không thay thế kiểm tra bằng MPU6050 trên board đích. Chỉ xuất `model_data.h` sau khi xác nhận license dữ liệu, schema/đơn vị/trục, cấu hình cảm biến, vị trí đeo và kết quả đánh giá theo subject; không diễn giải metric trên dữ liệu smartwatch/MPU6500 thành hiệu năng đã xác nhận của ESP32-S3 + MPU6050.

### Nguồn cổ tay khác đã rà soát ngày 20/10/2026

| Nguồn | Điểm gần với FallWatch | Khác biệt / điều kiện trước khi dùng |
|---|---|---|
| [HIFD – Heart Rate & IMU fall-detection dataset](https://github.com/nhoyh/HR_IMU_falldetection_dataset), giới thiệu trong [bài IEEE Access](https://doi.org/10.1109/ACCESS.2020.2969453) | README của repository mô tả 21 người, đeo cổ tay trái, 50 Hz, gồm fall, ADL và near-fall. Đây là nguồn gần nhất về vị trí và tần số lấy mẫu. | README mô tả accel đã loại gravity và gyro dưới dạng quaternion cùng droll/dpitch/dyaw, không chứng minh đó là sáu kênh raw MPU6050 tương đương firmware. Repository hiện không nêu rõ license của các file dữ liệu; cần xác nhận quyền dùng với tác giả trước khi tải/chia sẻ hoặc đưa vào training. Không dùng để xuất model MPU6050 khi schema, đơn vị và quyền sử dụng chưa rõ. |
| [UP-Fall Detection Dataset](https://sites.google.com/up.edu.mx/har-up/) và [bài mô tả gốc](https://doi.org/10.3390/s19091988) | Có trục accelerometer và angular velocity ở cổ tay trái, 17 người khỏe mạnh, mỗi hoạt động có ba lần thử. | Bản hợp nhất được công bố ở 18 Hz và dùng cảm biến Mbient MetaSensor, khác MPU6050 50 Hz. Các lần ngã là diễn lại có kiểm soát; trang dữ liệu yêu cầu trích dẫn nhưng không nêu license rõ ràng. Chỉ cân nhắc làm baseline riêng sau khi xác minh quyền và quy đổi schema; không dùng metric đó làm kết quả của thiết bị đích. |

PIF v2 khớp khai báo MPU6050, vị trí eo và cadence quan sát được 5 Hz, nhưng full-scale gốc chưa rõ và cadence thực của board chưa đo. Vì vậy model được xuất dưới dạng profile demo thử nghiệm; cần thu thêm dữ liệu đã gán nhãn bằng MPU6050 của dự án để kiểm tra domain shift trước khi dùng trong đánh giá sản phẩm.

## Tạo dataset và huấn luyện

```bash
python tinyml/src/prepare_dataset.py --csv tinyml/data/raw/imu.csv
python tinyml/src/train_models.py
```

Dataset phải có tối thiểu ba session độc lập cho mỗi nhãn. Pipeline từ chối nhãn FALL có `source_kind=DEVICE` hoặc `UNKNOWN`; FALL chỉ nhận từ `PUBLIC_DATASET`, `REPLAY` hoặc `FIXTURE`, theo quy trình thu thập an toàn. Chương trình phân chia session thành train/validation/test **trước** khi cắt cửa sổ để tránh các cửa sổ gần như trùng nhau xuất hiện ở nhiều tập. Các tập phải có đủ hai nhãn NORMAL và FALL. Nếu không đạt, hãy bổ sung dữ liệu hợp lệ; không tạo dữ liệu giả để lấp chỗ trống.

Chuẩn hóa neural network chỉ được fit trên train. Chọn giữa MLP và CNN theo metric validation đã khai báo (`fall_f1` mặc định; macro-F1 dùng để phá hòa); cây quyết định chỉ là baseline vì chưa có exporter TFLite tương ứng. Sau khi chọn model, ngưỡng FALL được chọn từ validation; test được dùng để báo kết quả ở argmax, ngưỡng validation và ngưỡng firmware đã cấu hình, không dùng để chọn ngưỡng. Báo cáo gồm accuracy, precision/recall/F1 từng lớp, false positive rate trên NORMAL, false negative rate trên FALL và confusion matrix. Model được chọn xuất thành TFLite cho huấn luyện; chỉ khi metadata **vị trí đeo, model cảm biến và tần số lấy mẫu của toàn bộ bản ghi** khớp cấu hình triển khai thì mới chép thành `artifacts/fallwatch_v1.tflite` và sinh `firmware/fallwatch_mqtt/model_data.h`. Nếu bộ dữ liệu mới không khớp thiết bị mục tiêu, pipeline gỡ cặp export cũ do chính nó sinh ra; nếu header hiện có không mang dấu nhận dạng pipeline, pipeline dừng thay vì xóa file không thuộc nó. Các tham số chuẩn hóa ở `artifacts/normalization.json` phải được áp dụng trước inference. Header bị git-ignore vì được tạo từ dữ liệu huấn luyện. Nguồn dữ liệu được ghi nhận theo khai báo CSV và chưa được xác minh độc lập. Kết quả chỉ phản ánh các recording cụ thể, không phải bảo đảm an toàn hoặc kết quả lâm sàng.

Đầu ra nằm trong `data/processed/`, `artifacts/` và `reports/generated/` (các tệp sinh đã được git-ignore). Script xuất MLP/CNN float TFLite và thử full INT8 với representative samples từ train; báo cáo chấm từng artifact trên cùng test split, lưu chênh lệch accuracy/FALL F1/dung lượng và đánh giá ngưỡng được chọn từ validation cùng ngưỡng firmware. Đây là metric TFLite chạy offline; độ trễ, RAM, Flash và khả năng chạy qua TFLite Micro **chưa được xác nhận** trên ESP32-S3.

## Tích hợp firmware

Firmware có đường inference TFLite Micro có điều kiện: script export header kèm resolver operator và xác thực input `(1, window, 6)`, output `(1, 2)`, dtype `float32`, thứ tự kênh/lớp, cadence và tham số chuẩn hóa. Header tương thích tự bật nhánh TinyML khi compile; nếu chưa có header, nhánh này vẫn tắt. Build TFLM đã được kiểm tra trước đó trên ESP32-S3 Arduino core 3.3.12 (core cung cấp `esp-tflite-micro` 1.4.0). Header PIF v2 hiện là model demo thử nghiệm, chưa chứng minh inference thật, độ trễ, RAM/Flash hay độ chính xác trên board. Sau khi nạp cần xác nhận Serial/MQTT có `prediction`, `model_version`, `confidence` và `inference_ms`, rồi đo false positive/negative với recording phù hợp. 5 Hz chưa xác nhận an toàn; SOS vật lý phải hoạt động độc lập với dự đoán ML.
