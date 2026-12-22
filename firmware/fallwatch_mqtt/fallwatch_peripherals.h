#pragma once

#include <Arduino.h>
#include <Wire.h>

#ifndef FALLWATCH_ENABLE_OLED
#define FALLWATCH_ENABLE_OLED 0
#endif
#ifndef FALLWATCH_ENABLE_MAX30102
#define FALLWATCH_ENABLE_MAX30102 0
#endif
#ifndef OLED_I2C_ADDRESS
#define OLED_I2C_ADDRESS 0x3C
#endif
#ifndef BATTERY_ADC_PIN
#define BATTERY_ADC_PIN -1
#endif
#ifndef BATTERY_DIVIDER_RATIO
#define BATTERY_DIVIDER_RATIO 2.0f
#endif
#ifndef BATTERY_EMPTY_VOLTS
#define BATTERY_EMPTY_VOLTS 3.30f
#endif
#ifndef BATTERY_FULL_VOLTS
#define BATTERY_FULL_VOLTS 4.20f
#endif
#ifndef FALL_ALERT_LED_PIN
#define FALL_ALERT_LED_PIN -1
#endif
#ifndef FALL_ALERT_BUZZER_PIN
#define FALL_ALERT_BUZZER_PIN -1
#endif
#ifndef FALL_ALERT_VIBRATOR_PIN
#define FALL_ALERT_VIBRATOR_PIN -1
#endif

#if FALLWATCH_ENABLE_OLED
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#define FALLWATCH_HAS_OLED 1
#else
#define FALLWATCH_HAS_OLED 0
#endif

#if FALLWATCH_ENABLE_MAX30102
#include <MAX30105.h>  // SparkFun MAX3010x library uses this header for MAX30102 too.
#include <spo2_algorithm.h>
#define FALLWATCH_HAS_MAX30102 1
#else
#define FALLWATCH_HAS_MAX30102 0
#endif

namespace fallwatch {

struct PeripheralReadings {
  bool heartRateValid = false;
  bool spo2Valid = false;
  bool batteryValid = false;
  uint16_t heartRateBpm = 0;
  uint8_t spo2Percent = 0;
  uint8_t batteryPercent = 0;
  float batteryVolts = 0.0f;
};

class Peripherals {
 public:
  void begin() {
#if FALL_ALERT_LED_PIN >= 0
    pinMode(FALL_ALERT_LED_PIN, OUTPUT);
    digitalWrite(FALL_ALERT_LED_PIN, LOW);
#endif
#if FALL_ALERT_BUZZER_PIN >= 0
    pinMode(FALL_ALERT_BUZZER_PIN, OUTPUT);
    digitalWrite(FALL_ALERT_BUZZER_PIN, LOW);
#endif
#if FALL_ALERT_VIBRATOR_PIN >= 0
    pinMode(FALL_ALERT_VIBRATOR_PIN, OUTPUT);
    digitalWrite(FALL_ALERT_VIBRATOR_PIN, LOW);
#endif
#if BATTERY_ADC_PIN >= 0
    analogReadResolution(12);
    analogSetPinAttenuation(BATTERY_ADC_PIN, ADC_11db);
#endif
#if FALLWATCH_HAS_OLED
    oledReady_ = display_.begin(SSD1306_SWITCHCAPVCC, OLED_I2C_ADDRESS, false, false);
    if (oledReady_) {
      display_.clearDisplay();
      display_.setTextColor(SSD1306_WHITE);
      display_.setTextSize(1);
      display_.setCursor(0, 0);
      display_.println(F("HealthGuard AI"));
      display_.println(F("Dang khoi dong..."));
      display_.display();
    } else {
      Serial.println(F("OLED SSD1306 not found or buffer allocation failed"));
    }
#endif
    const uint32_t now = millis();
    serviceMax30102(now, true);
    serviceBattery(now, true);
  }

  void update(uint32_t now, bool imuReady, bool wifiConnected, bool mqttConnected, bool fallActive) {
    serviceMax30102(now, false);
    serviceBattery(now, false);
    serviceAlert(now);
    renderStatus(now, imuReady, wifiConnected, mqttConnected, fallActive);
  }

  void startAlert(uint32_t now) {
    alertStartedAt_ = now;
    alertActive_ = true;
  }

  const PeripheralReadings& readings() const { return readings_; }

 private:
  static constexpr uint32_t SENSOR_RETRY_MS = 5000;
  static constexpr uint32_t VITAL_FRESHNESS_MS = 10000;
  static constexpr uint32_t BATTERY_SAMPLE_MS = 2000;
  static constexpr uint32_t DISPLAY_REFRESH_MS = 1000;
  static constexpr uint32_t ALERT_DURATION_MS = 10000;
  static constexpr uint32_t ALERT_PULSE_PERIOD_MS = 1000;
  static constexpr uint32_t ALERT_PULSE_ON_MS = 250;

  PeripheralReadings readings_;
  uint32_t lastMaxInitAt_ = 0;
  uint32_t lastVitalsAt_ = 0;
  uint32_t lastBatteryAt_ = 0;
  uint32_t lastDisplayAt_ = 0;
  uint32_t alertStartedAt_ = 0;
  bool alertActive_ = false;
  bool maxInitAttempted_ = false;
  bool batterySampled_ = false;
#if FALLWATCH_HAS_OLED
  Adafruit_SSD1306 display_{128, 64, &Wire, -1};
  bool oledReady_ = false;
#endif
#if FALLWATCH_HAS_MAX30102
  static constexpr size_t PPG_WINDOW_SAMPLES = 100;
  static constexpr size_t PPG_RECALCULATE_SAMPLES = 25;
  MAX30105 max30102_;
  uint32_t redWindow_[PPG_WINDOW_SAMPLES] = {};
  uint32_t irWindow_[PPG_WINDOW_SAMPLES] = {};
  uint32_t redOrdered_[PPG_WINDOW_SAMPLES] = {};
  uint32_t irOrdered_[PPG_WINDOW_SAMPLES] = {};
  uint16_t ppgCount_ = 0;
  uint16_t ppgWriteIndex_ = 0;
  uint8_t ppgSamplesSinceCalculation_ = 0;
  bool maxReady_ = false;
#endif

  void serviceMax30102(uint32_t now, bool force) {
#if FALLWATCH_HAS_MAX30102
    if (!maxReady_) {
      if (!force && maxInitAttempted_ && now - lastMaxInitAt_ < SENSOR_RETRY_MS) return;
      maxInitAttempted_ = true;
      lastMaxInitAt_ = now;
      if (!max30102_.begin(Wire1, I2C_SPEED_FAST, MAX30105_ADDRESS)) {
        Serial.println(F("MAX30102 not found at I2C 0x57; retrying"));
        return;
      }
      // Effective sample rate is 25 Hz after 4-sample averaging. This matches
      // the bundled 100-sample/4-second Maxim heart-rate + SpO2 algorithm.
      max30102_.setup(0x1F, 4, 2, 100, 411, 4096);
      max30102_.setPulseAmplitudeRed(0x1F);
      max30102_.setPulseAmplitudeIR(0x1F);
      max30102_.setPulseAmplitudeGreen(0);
      maxReady_ = true;
      Serial.println(F("MAX30102 connected; PPG sampling at 25 Hz effective"));
      return;
    }

    max30102_.check();
    while (max30102_.available()) {
      const uint32_t red = max30102_.getFIFORed();
      const uint32_t infrared = max30102_.getFIFOIR();
      max30102_.nextSample();

      redWindow_[ppgWriteIndex_] = red;
      irWindow_[ppgWriteIndex_] = infrared;
      ppgWriteIndex_ = (ppgWriteIndex_ + 1) % PPG_WINDOW_SAMPLES;
      if (ppgCount_ < PPG_WINDOW_SAMPLES) ppgCount_++;
      if (ppgSamplesSinceCalculation_ < UINT8_MAX) ppgSamplesSinceCalculation_++;
      if (ppgCount_ < PPG_WINDOW_SAMPLES || ppgSamplesSinceCalculation_ < PPG_RECALCULATE_SAMPLES) continue;
      ppgSamplesSinceCalculation_ = 0;

      for (size_t i = 0; i < PPG_WINDOW_SAMPLES; ++i) {
        const size_t source = (ppgWriteIndex_ + i) % PPG_WINDOW_SAMPLES;
        redOrdered_[i] = redWindow_[source];
        irOrdered_[i] = irWindow_[source];
      }

      int32_t spo2 = -1;
      int32_t heartRate = -1;
      int8_t spo2Valid = 0;
      int8_t heartRateValid = 0;
      maxim_heart_rate_and_oxygen_saturation(
          irOrdered_, static_cast<int32_t>(PPG_WINDOW_SAMPLES), redOrdered_,
          &spo2, &spo2Valid, &heartRate, &heartRateValid);
      readings_.heartRateValid = heartRateValid != 0 && heartRate >= 35 && heartRate <= 220;
      readings_.spo2Valid = spo2Valid != 0 && spo2 >= 70 && spo2 <= 100;
      if (readings_.heartRateValid) readings_.heartRateBpm = static_cast<uint16_t>(heartRate);
      if (readings_.spo2Valid) readings_.spo2Percent = static_cast<uint8_t>(spo2);
      lastVitalsAt_ = now;
    }
    if (lastVitalsAt_ == 0 || now - lastVitalsAt_ > VITAL_FRESHNESS_MS) {
      readings_.heartRateValid = false;
      readings_.spo2Valid = false;
    }
#else
    (void)now;
    (void)force;
#if FALLWATCH_ENABLE_MAX30102
    static bool warned = false;
    if (!warned) {
      Serial.println(F("MAX30102 enabled but SparkFun MAX3010x library is missing"));
      warned = true;
    }
#endif
#endif
  }

  void serviceBattery(uint32_t now, bool force) {
#if BATTERY_ADC_PIN >= 0
    if (!force && batterySampled_ && now - lastBatteryAt_ < BATTERY_SAMPLE_MS) return;
    batterySampled_ = true;
    lastBatteryAt_ = now;
    const uint32_t millivolts = analogReadMilliVolts(BATTERY_ADC_PIN);
    const float volts = (static_cast<float>(millivolts) / 1000.0f) * BATTERY_DIVIDER_RATIO;
    if (volts < BATTERY_EMPTY_VOLTS || volts > BATTERY_FULL_VOLTS + 0.15f) {
      readings_.batteryValid = false;
      return;
    }
    const float percent = (volts - BATTERY_EMPTY_VOLTS) * 100.0f /
        (BATTERY_FULL_VOLTS - BATTERY_EMPTY_VOLTS);
    readings_.batteryVolts = volts;
    readings_.batteryPercent = static_cast<uint8_t>(constrain(percent, 0.0f, 100.0f));
    readings_.batteryValid = true;
#else
    (void)now;
    (void)force;
#endif
  }

  void serviceAlert(uint32_t now) {
    if (alertActive_ && now - alertStartedAt_ >= ALERT_DURATION_MS) alertActive_ = false;
    const uint32_t elapsed = now - alertStartedAt_;
    const bool pulseOn = alertActive_ && elapsed % ALERT_PULSE_PERIOD_MS < ALERT_PULSE_ON_MS;
#if FALL_ALERT_LED_PIN >= 0
    digitalWrite(FALL_ALERT_LED_PIN, pulseOn ? HIGH : LOW);
#endif
#if FALL_ALERT_BUZZER_PIN >= 0
    digitalWrite(FALL_ALERT_BUZZER_PIN, pulseOn ? HIGH : LOW);
#endif
#if FALL_ALERT_VIBRATOR_PIN >= 0
    digitalWrite(FALL_ALERT_VIBRATOR_PIN, pulseOn ? HIGH : LOW);
#endif
  }

  void renderStatus(uint32_t now, bool imuReady, bool wifiConnected, bool mqttConnected, bool fallActive) {
#if FALLWATCH_HAS_OLED
    if (!oledReady_ || (!forceDisplay(now))) return;
    display_.clearDisplay();
    display_.setCursor(0, 0);
    display_.setTextSize(1);
    display_.println(F("HealthGuard AI"));
    display_.drawFastHLine(0, 10, 128, SSD1306_WHITE);
    display_.setCursor(0, 14);
    display_.print(F("IMU: ")); display_.println(imuReady ? F("OK") : F("WAIT"));
    display_.print(F("HR: "));
    if (readings_.heartRateValid) { display_.print(readings_.heartRateBpm); display_.println(F(" bpm")); }
    else display_.println(F("--"));
    display_.print(F("SpO2: "));
    if (readings_.spo2Valid) { display_.print(readings_.spo2Percent); display_.println(F(" %")); }
    else display_.println(F("--"));
    display_.print(F("WiFi/MQTT: "));
    display_.print(wifiConnected ? F("Y") : F("N"));
    display_.print('/'); display_.println(mqttConnected ? F("Y") : F("N"));
    display_.print(F("Pin: "));
    if (readings_.batteryValid) { display_.print(readings_.batteryPercent); display_.println(F("% est.")); }
    else display_.println(F("--"));
    display_.print(F("Trang thai: "));
    display_.println((fallActive || alertActive_) ? F("CANH BAO") : F("THEO DOI"));
    display_.display();
#else
    (void)now;
    (void)imuReady;
    (void)wifiConnected;
    (void)mqttConnected;
    (void)fallActive;
#endif
  }

  bool forceDisplay(uint32_t now) {
    if (lastDisplayAt_ != 0 && now - lastDisplayAt_ < DISPLAY_REFRESH_MS) return false;
    lastDisplayAt_ = now;
    return true;
  }
};

}  // namespace fallwatch
