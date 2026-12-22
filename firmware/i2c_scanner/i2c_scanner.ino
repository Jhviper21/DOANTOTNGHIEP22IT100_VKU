// I2C bus diagnostic for ESP32-S3. Reports responding 7-bit addresses only;
// it does not generate or publish sensor measurements.

#include <Arduino.h>
#include <Wire.h>

// Keep in sync with firmware/fallwatch_mqtt/secrets.example.h.
constexpr int8_t MPU6050_SDA_PIN = 16;
constexpr int8_t MPU6050_SCL_PIN = 17;
constexpr int8_t MAX30102_SDA_PIN = 10;
constexpr int8_t MAX30102_SCL_PIN = 11;

void scanI2cBus(TwoWire& bus, const char* busName) {
  uint8_t found = 0;
  Serial.printf("Scanning %s addresses 0x08-0x77...\n", busName);

  for (uint8_t address = 0x08; address <= 0x77; ++address) {
    bus.beginTransmission(address);
    const uint8_t error = bus.endTransmission();
    if (error == 0) {
      Serial.printf("%s: device found at 0x%02X\n", busName, address);
      ++found;
    }
  }

  if (found == 0) Serial.printf("%s: no devices found; check power, GND, SDA/SCL, and pin configuration.\n", busName);
  else Serial.printf("%s: scan complete, %u device(s) found.\n", busName, found);
}

void setup() {
  Serial.begin(115200);
  const uint32_t serialWaitStartedAt = millis();
  while (!Serial && millis() - serialWaitStartedAt < 5000) delay(10);
  delay(100);
  Wire.begin(MPU6050_SDA_PIN, MPU6050_SCL_PIN);
  Wire1.begin(MAX30102_SDA_PIN, MAX30102_SCL_PIN);
  Wire.setClock(100000);
  Wire1.setClock(100000);
  Serial.println("FallWatch ESP32-S3 I2C scanner · 115200 baud");
  Serial.printf("MPU6050 bus: SDA=%d SCL=%d\n", MPU6050_SDA_PIN, MPU6050_SCL_PIN);
  Serial.printf("MAX30102 bus: SDA=%d SCL=%d\n", MAX30102_SDA_PIN, MAX30102_SCL_PIN);
  scanI2cBus(Wire, "MPU6050 bus");
  scanI2cBus(Wire1, "MAX30102 bus");
}

void loop() {
  delay(2000);
  scanI2cBus(Wire, "MPU6050 bus");
  scanI2cBus(Wire1, "MAX30102 bus");
}
