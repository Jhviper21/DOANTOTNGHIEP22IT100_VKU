#pragma once

// Copy this file to secrets.h and fill in local development values.
// Do not commit secrets.h.
constexpr char WIFI_SSID[] = "YOUR_WIFI_SSID";
constexpr char WIFI_PASSWORD[] = "YOUR_WIFI_PASSWORD";

// Use the computer's LAN IPv4 address, not localhost/127.0.0.1.
constexpr char MQTT_HOST[] = "YOUR_COMPUTER_LAN_IP";
constexpr uint16_t MQTT_PORT = 1883;
constexpr char MQTT_USERNAME[] = "fallwatch_device";
constexpr char MQTT_PASSWORD[] = "CHANGE_ME";
constexpr char MQTT_TOPIC_PREFIX[] = "eldercare";
constexpr char DEVICE_ID[] = "esp32s3-01";

// Separate I2C buses make direct sensor wiring easier on the user's board.
// MPU6050 uses Wire; MAX30102 uses Wire1. Both sensors share 3V3 and GND.
constexpr int8_t MPU6050_SDA_PIN = 16;
constexpr int8_t MPU6050_SCL_PIN = 17;
constexpr int8_t MAX30102_SDA_PIN = 10;
constexpr int8_t MAX30102_SCL_PIN = 11;

// Optional active-low SOS push button wired between this GPIO and GND.
// GPIO4 is visible on the board's lower header row in the supplied photo.
constexpr int8_t SOS_BUTTON_PIN = 4;

// Optional second SOS button on a separate GPIO; -1 disables it.
#define SOS_BUTTON_PIN_2 -1

// Hardware options are implemented in the firmware. Sensor drivers start
// only when the module is detected on its configured I2C bus.
#define FALLWATCH_ENABLE_OLED 0
#define FALLWATCH_ENABLE_MAX30102 1
#define OLED_I2C_ADDRESS 0x3C

// Battery sensing is off until a protected voltage-divider ADC input is wired.
// Example divider: battery+ -> 100k -> ADC -> 100k -> GND (ratio 2.0).
#define BATTERY_ADC_PIN -1
#define BATTERY_DIVIDER_RATIO 2.0f
#define BATTERY_EMPTY_VOLTS 3.30f
#define BATTERY_FULL_VOLTS 4.20f

// GPIO5: LED via series resistor. GPIO6/7: buzzer/motor via transistor drivers.
// Do not connect a buzzer or motor directly to an ESP32 GPIO.
#define FALL_ALERT_LED_PIN 5
#define FALL_ALERT_BUZZER_PIN 6
#define FALL_ALERT_VIBRATOR_PIN 7
