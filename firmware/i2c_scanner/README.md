# FallWatch I²C scanner

Use this diagnostic sketch when the main firmware reports that MPU6050 or MAX30102 is not detected. It only checks I²C acknowledgements; it does not read health measurements, publish MQTT data, or run TinyML.

## Bus and expected addresses

| Bus | ESP32-S3 pins | Expected device address |
|---|---|---|
| MPU6050 (`Wire`) | SDA GPIO16, SCL GPIO17 | `0x68` (AD0 low) or `0x69` (AD0 high) |
| MAX30102 (`Wire1`) | SDA GPIO10, SCL GPIO11 | `0x57` |

The MAX30102 is optional for the current MPU6050/TinyML diagnosis. Its absence does not prevent scanning the MPU6050 bus.

## Run it in Arduino IDE

1. Keep the ESP32-S3 connected by a data USB cable. In Arduino IDE, select **ESP32S3 Dev Module** and the board's current `/dev/cu.usbmodem...` port.
2. Open `firmware/i2c_scanner/i2c_scanner.ino` as a sketch and upload it. Close Serial Monitor while uploading if the IDE reports that the port is busy.
3. Open Serial Monitor at **115200 baud**. If it is blank, press the board's **RST** button once and wait up to 5 seconds.
4. Read the `MPU6050 bus` and `MAX30102 bus` results. The scan repeats every 2 seconds.

If the MPU6050 bus reports no device, disconnect USB power before checking VCC→3V3, GND→GND, SDA→GPIO16, and SCL→GPIO17. Do not connect the I²C pull-ups to 5 V. A successful `0x68`/`0x69` scan confirms only that a device acknowledged; it does not prove that sensor samples are valid.

After diagnosis, reopen `firmware/fallwatch_mqtt/fallwatch_mqtt.ino` and upload the main firmware again before testing MQTT/TinyML.
