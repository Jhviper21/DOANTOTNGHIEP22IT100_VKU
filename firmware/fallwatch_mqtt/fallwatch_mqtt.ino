// MQTT transport bridge for the FallWatch ESP32-S3.
// This sketch validates Wi-Fi -> Mosquitto -> Node API -> PostgreSQL.
// Experimental PIF v2 profile: MPU6050/TinyML input at 5 Hz; dashboard preview at 1 Hz.

#include <Arduino.h>
#include <ArduinoJson.h>
#include <ArduinoMqttClient.h>
#include <Adafruit_MPU6050.h>
#include <esp_system.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/task.h>
#include <WiFi.h>
#include <WiFiClient.h>
#include <Wire.h>

#ifndef FALLWATCH_ENABLE_TINYML
#if __has_include("model_data.h")
#define FALLWATCH_ENABLE_TINYML 1
#else
#define FALLWATCH_ENABLE_TINYML 0
#endif
#endif

#if __has_include("secrets.h")
#include "secrets.h"
#define FALLWATCH_HAS_SECRETS 1
#else
#include "secrets.example.h"
#define FALLWATCH_HAS_SECRETS 0
#endif
#include "fallwatch_inference.h"
#include "sample_timing.h"
#include "fallwatch_peripherals.h"
#ifndef FALLWATCH_FALL_THRESHOLD
#define FALLWATCH_FALL_THRESHOLD 0.80f
#endif
#ifndef SOS_BUTTON_PIN_2
#define SOS_BUTTON_PIN_2 -1
#endif
#ifndef FALL_ALERT_LED_PIN
#define FALL_ALERT_LED_PIN -1
#endif
#ifndef FALL_ALERT_BUZZER_PIN
#define FALL_ALERT_BUZZER_PIN -1
#endif

namespace {
constexpr uint32_t TELEMETRY_INTERVAL_MS = 1000;
constexpr uint32_t RECONNECT_INTERVAL_MS = 5000;
constexpr uint32_t WIFI_CONNECT_TIMEOUT_MS = 20000;
constexpr uint32_t SOS_RETRY_INTERVAL_MS = 1000;
constexpr uint32_t SENSOR_TASK_PERIOD_MS = 10;
constexpr uint32_t IMU_SAMPLE_RATE_HZ = 5;  // Experimental PIF v2-compatible model/input profile.
constexpr uint32_t IMU_SAMPLE_INTERVAL_MS = 1000 / IMU_SAMPLE_RATE_HZ;
constexpr uint8_t IMU_STREAM_RATE_HZ = 1;
constexpr uint8_t IMU_STREAM_DIVISOR = IMU_SAMPLE_RATE_HZ / IMU_STREAM_RATE_HZ;
// Match tinyml/config/default.json: gaps over 2.5 expected periods start a new window.
constexpr uint32_t IMU_MAX_CONTIGUOUS_GAP_MS = IMU_SAMPLE_INTERVAL_MS * 5 / 2;
constexpr uint32_t IMU_RETRY_INTERVAL_MS = 5000;
constexpr uint32_t IMU_FRESHNESS_LIMIT_MS = 1000;
constexpr uint8_t IMU_FAILURES_BEFORE_REINIT = 3;
constexpr float GRAVITY_MPS2 = 9.80665f;
constexpr float RADIANS_TO_DEGREES = 57.2957795f;
constexpr uint8_t MPU6050_SAMPLE_RATE_DIVISOR = 1000 / IMU_SAMPLE_RATE_HZ - 1;  // DLPF on: 1 kHz / (1 + divisor).
static_assert(1000 % IMU_SAMPLE_RATE_HZ == 0, "MPU6050 sample rate must divide 1 kHz exactly");
#if FALLWATCH_ENABLE_TINYML && FALLWATCH_HAS_TFLM_MODEL
static_assert(FALLWATCH_MODEL_SAMPLE_RATE_HZ == IMU_SAMPLE_RATE_HZ,
              "TinyML model sampling rate does not match the MPU6050 firmware profile");
#endif
constexpr uint32_t SOS_DEBOUNCE_MS = 50;
constexpr uint32_t FALL_ALERT_COOLDOWN_MS = 30000;
constexpr size_t MQTT_TOPIC_BUFFER_SIZE = 256;
constexpr size_t MQTT_PAYLOAD_BUFFER_SIZE = 768;
constexpr uint8_t SOS_QUEUE_LENGTH = 4;
constexpr uint8_t IMU_STREAM_QUEUE_LENGTH = 1;  // Keep the newest sample; never replay stale live data.

struct TelemetrySnapshot {
  bool imuReady;
  bool imuHasSample;
  bool tinyMlOutputAvailable;
  bool tinyMlFallPrediction;
  bool fallEventPending;
  uint32_t lastGoodImuSampleAt;
  uint32_t tinyMlInferenceMs;
  float accelXG;
  float accelYG;
  float accelZG;
  float gyroXDps;
  float gyroYDps;
  float gyroZDps;
  float latestFallProbability;
  float fallEventConfidence;
  fallwatch::PeripheralReadings peripheralReadings;
};

struct SosMessage {
  char eventId[128];
};

struct ImuStreamSample {
  uint32_t deviceMillis;
  float accelXG;
  float accelYG;
  float accelZG;
  float gyroXDps;
  float gyroYDps;
  float gyroZDps;
};

WiFiClient networkClient;
MqttClient mqttClient(networkClient);
Adafruit_MPU6050 imu;
fallwatch::Peripherals peripherals;

uint32_t lastTelemetryAt = 0;
uint32_t lastWifiAttemptAt = 0;
uint32_t lastMqttAttemptAt = 0;
uint32_t lastImuSampleAt = 0;
uint32_t lastImuInitAttemptAt = 0;
uint32_t lastGoodImuSampleAt = 0;
constexpr int8_t SOS_BUTTON_PINS[] = {SOS_BUTTON_PIN, SOS_BUTTON_PIN_2};
uint32_t sosButtonChangedAt[2] = {};
bool imuReady = false;
bool imuHasSample = false;
uint8_t consecutiveImuFailures = 0;
bool sosButtonStableState[2] = {HIGH, HIGH};
bool tinyMlReady = false;
bool tinyMlOutputAvailable = false;
bool tinyMlFallPrediction = false;
bool fallEventPending = false;
bool fallConditionLatched = false;
bool hasTriggeredFallAlert = false;
uint32_t bootNonce = 0;
uint32_t telemetrySequence = 0;
uint32_t sosSequence = 0;
uint32_t lastSosAttemptAt = 0;
uint32_t imuStreamSequence = 0;
uint32_t tinyMlInferenceMs = 0;
uint32_t lastFallAlertAt = 0;
QueueHandle_t telemetrySnapshotQueue = nullptr;
QueueHandle_t sosQueue = nullptr;
QueueHandle_t imuStreamQueue = nullptr;
portMUX_TYPE fallEventMux = portMUX_INITIALIZER_UNLOCKED;
portMUX_TYPE networkStateMux = portMUX_INITIALIZER_UNLOCKED;
bool mqttConnectedSnapshot = false;
bool wifiConnectPending = false;
bool sensorTaskStarted = false;
float latestFallProbability = 0.0f;
float fallEventConfidence = 0.0f;
float imuWindow[FALLWATCH_WINDOW_SAMPLES][FALLWATCH_CHANNEL_COUNT] = {};
float orderedInferenceWindow[FALLWATCH_WINDOW_SAMPLES][FALLWATCH_CHANNEL_COUNT] = {};
uint16_t imuWindowCount = 0;
uint16_t imuWindowWriteIndex = 0;
uint16_t imuSamplesSinceInference = 0;
uint8_t imuStreamSampleDivider = 0;
float accelXG = 0.0f, accelYG = 0.0f, accelZG = 0.0f;
float gyroXDps = 0.0f, gyroYDps = 0.0f, gyroZDps = 0.0f;
FallwatchInference fallwatchInference;
constexpr char FIRMWARE_VERSION[] = "0.6.5";

bool buildTopic(char *buffer, size_t capacity, const char *suffix) {
  const int written = snprintf(buffer, capacity, "%s/%s/%s", MQTT_TOPIC_PREFIX, DEVICE_ID, suffix);
  if (written < 0 || static_cast<size_t>(written) >= capacity) {
    Serial.println("MQTT topic exceeds its buffer");
    return false;
  }
  return true;
}

void createMessageId(char *buffer, size_t capacity, const char *kind, uint32_t sequence) {
  snprintf(buffer, capacity, "%s-%08lx-%s-%lu", DEVICE_ID,
           static_cast<unsigned long>(bootNonce), kind, static_cast<unsigned long>(sequence));
}

bool publishJson(const char *topic, JsonDocument &document, bool retained = false,
                 uint8_t qos = 1, bool logPublish = true) {
  char payload[MQTT_PAYLOAD_BUFFER_SIZE];
  const size_t size = serializeJson(document, payload, sizeof(payload));
  if (size == 0 || size >= sizeof(payload)) {
    Serial.println("MQTT payload is empty or too large");
    return false;
  }

  const uint32_t publishStartedAt = millis();
  if (mqttClient.beginMessage(topic, size, retained, qos) != 1) {
    const uint32_t publishDurationMs = millis() - publishStartedAt;
    Serial.printf("MQTT could not start a QoS %u message after %lu ms\n", static_cast<unsigned>(qos),
                  static_cast<unsigned long>(publishDurationMs));
    if (publishDurationMs > IMU_MAX_CONTIGUOUS_GAP_MS) {
      Serial.println("WARNING: MQTT publish is delaying network servicing; IMU sampling runs in a separate loop.");
    }
    return false;
  }
  const size_t written = mqttClient.write(reinterpret_cast<const uint8_t *>(payload), size);
  if (written != size) {
    Serial.printf("MQTT payload write was incomplete (%u/%u bytes); closing connection\n",
                  static_cast<unsigned>(written), static_cast<unsigned>(size));
    networkClient.stop();
    mqttClient.stop();
    return false;
  }
  const bool sent = mqttClient.endMessage() == 1;
  const uint32_t publishDurationMs = millis() - publishStartedAt;
  if (logPublish) {
    Serial.printf("MQTT %s: %s (%lu ms)\n", sent ? "published" : "publish failed", topic,
                  static_cast<unsigned long>(publishDurationMs));
  }
  if (publishDurationMs > IMU_MAX_CONTIGUOUS_GAP_MS) {
    Serial.println("WARNING: MQTT publish is delaying network servicing; IMU sampling runs in a separate loop.");
  }
  return sent;
}

bool publishTelemetry(const TelemetrySnapshot& snapshot) {
  JsonDocument document;
  char messageId[128];
  const bool sampleFresh = snapshot.imuReady && snapshot.imuHasSample &&
                           millis() - snapshot.lastGoodImuSampleAt <= IMU_FRESHNESS_LIMIT_MS;
  const bool inferenceFresh = sampleFresh && snapshot.tinyMlOutputAvailable;
  createMessageId(messageId, sizeof(messageId), "T", ++telemetrySequence);
  document["message_id"] = messageId;
  document["source"] = "DEVICE";
  document["activity"] = "UNKNOWN";
  if (inferenceFresh) {
    document["prediction"] = snapshot.tinyMlFallPrediction ? "FALL" : "NORMAL";
    document["confidence"] = snapshot.fallEventPending ? snapshot.fallEventConfidence
        : (snapshot.tinyMlFallPrediction ? snapshot.latestFallProbability : 1.0f - snapshot.latestFallProbability);
  } else {
    document["prediction"] = nullptr;
    document["confidence"] = nullptr;
  }
  document["model_version"] = inferenceFresh ? FallwatchInference::modelVersion() : nullptr;
  if (inferenceFresh) document["inference_ms"] = snapshot.tinyMlInferenceMs;
  else document["inference_ms"] = nullptr;
  document["firmware_version"] = FIRMWARE_VERSION;
  document["fall_detected"] = snapshot.fallEventPending;
  document["signal_quality"] = sampleFresh ? "GOOD" : "INVALID";
  if (sampleFresh) {
    document["ax"] = snapshot.accelXG * GRAVITY_MPS2;
    document["ay"] = snapshot.accelYG * GRAVITY_MPS2;
    document["az"] = snapshot.accelZG * GRAVITY_MPS2;
    document["gx"] = snapshot.gyroXDps;
    document["gy"] = snapshot.gyroYDps;
    document["gz"] = snapshot.gyroZDps;
  } else {
    document["ax"] = nullptr;
    document["ay"] = nullptr;
    document["az"] = nullptr;
    document["gx"] = nullptr;
    document["gy"] = nullptr;
    document["gz"] = nullptr;
  }
  const fallwatch::PeripheralReadings& peripheralReadings = snapshot.peripheralReadings;
  if (peripheralReadings.heartRateValid) document["heart_rate"] = peripheralReadings.heartRateBpm;
  else document["heart_rate"] = nullptr;
  if (peripheralReadings.spo2Valid) document["spo2"] = peripheralReadings.spo2Percent;
  else document["spo2"] = nullptr;
  if (peripheralReadings.batteryValid) document["battery_percent"] = peripheralReadings.batteryPercent;
  else document["battery_percent"] = nullptr;
  document["rssi"] = WiFi.RSSI();

  char topic[MQTT_TOPIC_BUFFER_SIZE];
  if (!buildTopic(topic, sizeof(topic), "telemetry")) return false;
  const bool sent = publishJson(topic, document);
  if (sent && snapshot.fallEventPending) {
    portENTER_CRITICAL(&fallEventMux);
    fallEventPending = false;
    portEXIT_CRITICAL(&fallEventMux);
  }
  return sent;
}

bool publishSos(const char *eventId) {
  JsonDocument document;
  document["event_id"] = eventId;
  document["type"] = "SOS";
  document["message"] = "SOS button pressed";

  char topic[MQTT_TOPIC_BUFFER_SIZE];
  if (!buildTopic(topic, sizeof(topic), "alert")) return false;
  return publishJson(topic, document);
}

bool publishImuSample(const ImuStreamSample& sample) {
  JsonDocument document;
  char sampleId[128];
  createMessageId(sampleId, sizeof(sampleId), "I", ++imuStreamSequence);
  document["sample_id"] = sampleId;
  document["device_millis"] = sample.deviceMillis;
  document["sample_rate_hz"] = IMU_STREAM_RATE_HZ;
  document["ax"] = sample.accelXG * GRAVITY_MPS2;
  document["ay"] = sample.accelYG * GRAVITY_MPS2;
  document["az"] = sample.accelZG * GRAVITY_MPS2;
  document["gx"] = sample.gyroXDps;
  document["gy"] = sample.gyroYDps;
  document["gz"] = sample.gyroZDps;

  char topic[MQTT_TOPIC_BUFFER_SIZE];
  if (!buildTopic(topic, sizeof(topic), "imu")) return false;
  // QoS 0 is intentional: this live ring buffer does not persist or retry stale samples.
  return publishJson(topic, document, false, 0, false);
}

void publishStatus(const char *status) {
  JsonDocument document;
  document["status"] = status;
  document["firmware_version"] = FIRMWARE_VERSION;
  char topic[MQTT_TOPIC_BUFFER_SIZE];
  if (!buildTopic(topic, sizeof(topic), "status")) return;
  publishJson(topic, document, true);
}

void setMqttConnectedSnapshot(bool connected) {
  portENTER_CRITICAL(&networkStateMux);
  mqttConnectedSnapshot = connected;
  portEXIT_CRITICAL(&networkStateMux);
}

bool getMqttConnectedSnapshot() {
  portENTER_CRITICAL(&networkStateMux);
  const bool connected = mqttConnectedSnapshot;
  portEXIT_CRITICAL(&networkStateMux);
  return connected;
}

void enqueueImuStreamSample(uint32_t sampleAt) {
  if (imuStreamQueue == nullptr) return;
  ImuStreamSample sample{};
  sample.deviceMillis = sampleAt;
  sample.accelXG = accelXG;
  sample.accelYG = accelYG;
  sample.accelZG = accelZG;
  sample.gyroXDps = gyroXDps;
  sample.gyroYDps = gyroYDps;
  sample.gyroZDps = gyroZDps;
  // Overwrite a pending item so reconnects deliver only a fresh sample.
  xQueueOverwrite(imuStreamQueue, &sample);
}

void handleFallPrediction(bool isFall, float confidence, uint32_t now) {
  if (!isFall) {
    fallConditionLatched = false;
    return;
  }
  if (fallConditionLatched) return;
  fallConditionLatched = true;

  const bool cooldownElapsed = !hasTriggeredFallAlert || now - lastFallAlertAt >= FALL_ALERT_COOLDOWN_MS;
  if (!cooldownElapsed) return;
  portENTER_CRITICAL(&fallEventMux);
  const bool alreadyPending = fallEventPending;
  if (!alreadyPending) fallEventPending = true;
  portEXIT_CRITICAL(&fallEventMux);
  if (alreadyPending) return;
  fallEventConfidence = confidence;
  peripherals.startAlert(now);
  lastFallAlertAt = now;
  hasTriggeredFallAlert = true;
  Serial.printf("TinyML FALL event latched (confidence %.3f)\n", confidence);
}

void serviceImu() {
  const uint32_t now = millis();
  if (!imuReady) {
    if (lastImuInitAttemptAt != 0 && now - lastImuInitAttemptAt < IMU_RETRY_INTERVAL_MS) return;
    lastImuInitAttemptAt = now;
    bool ready = imu.begin(0x68, &Wire);
    if (!ready) ready = imu.begin(0x69, &Wire);
    if (!ready) {
      Serial.println("MPU6050 not found at I2C 0x68 or 0x69; retrying");
      return;
    }
    imu.setAccelerometerRange(MPU6050_RANGE_4_G);
    imu.setGyroRange(MPU6050_RANGE_500_DEG);
    imu.setFilterBandwidth(MPU6050_BAND_5_HZ);
    imu.setSampleRateDivisor(MPU6050_SAMPLE_RATE_DIVISOR);
    imuReady = true;
    Serial.println("MPU6050 connected; configured for experimental 5 Hz PIF-compatible sampling");
    return;
  }

  if (now - lastImuSampleAt < IMU_SAMPLE_INTERVAL_MS) return;
  const uint32_t previousSampleAt = lastImuSampleAt;
  lastImuSampleAt = now;
  if (fallwatch::sampleGapExceeded(previousSampleAt, now, IMU_MAX_CONTIGUOUS_GAP_MS)) {
    // Do not infer across scheduling delays or sensor stalls.
    imuWindowCount = 0;
    imuWindowWriteIndex = 0;
    imuSamplesSinceInference = 0;
    imuStreamSampleDivider = 0;
    tinyMlOutputAvailable = false;
    fallConditionLatched = false;
  }
  sensors_event_t acceleration;
  sensors_event_t rotation;
  sensors_event_t temperature;
  if (!imu.getEvent(&acceleration, &rotation, &temperature)) {
    imuHasSample = false;
    tinyMlOutputAvailable = false;
    imuWindowCount = 0;
    imuWindowWriteIndex = 0;
    imuSamplesSinceInference = 0;
    imuStreamSampleDivider = 0;
    if (consecutiveImuFailures < UINT8_MAX) consecutiveImuFailures++;
    Serial.println("MPU6050 sample read failed");
    if (consecutiveImuFailures >= IMU_FAILURES_BEFORE_REINIT) {
      imuReady = false;
      lastImuInitAttemptAt = now;
      consecutiveImuFailures = 0;
      Serial.println("MPU6050 read failures exceeded limit; reinitializing I2C sensor");
    }
    return;
  }
  // The Adafruit driver returns acceleration in m/s^2 and angular rate in rad/s.
  accelXG = acceleration.acceleration.x / GRAVITY_MPS2;
  accelYG = acceleration.acceleration.y / GRAVITY_MPS2;
  accelZG = acceleration.acceleration.z / GRAVITY_MPS2;
  gyroXDps = rotation.gyro.x * RADIANS_TO_DEGREES;
  gyroYDps = rotation.gyro.y * RADIANS_TO_DEGREES;
  gyroZDps = rotation.gyro.z * RADIANS_TO_DEGREES;
  lastGoodImuSampleAt = now;
  imuHasSample = true;
  consecutiveImuFailures = 0;
  imuWindow[imuWindowWriteIndex][0] = accelXG;
  imuWindow[imuWindowWriteIndex][1] = accelYG;
  imuWindow[imuWindowWriteIndex][2] = accelZG;
  imuWindow[imuWindowWriteIndex][3] = gyroXDps;
  imuWindow[imuWindowWriteIndex][4] = gyroYDps;
  imuWindow[imuWindowWriteIndex][5] = gyroZDps;
  imuWindowWriteIndex = (imuWindowWriteIndex + 1) % FALLWATCH_WINDOW_SAMPLES;
  if (++imuStreamSampleDivider >= IMU_STREAM_DIVISOR) {
    imuStreamSampleDivider = 0;
    enqueueImuStreamSample(now);
  }
  if (imuWindowCount < FALLWATCH_WINDOW_SAMPLES) imuWindowCount++;
  if (imuSamplesSinceInference < UINT16_MAX) imuSamplesSinceInference++;
  if (tinyMlReady && imuWindowCount == FALLWATCH_WINDOW_SAMPLES && imuSamplesSinceInference >= FALLWATCH_WINDOW_SAMPLES / 2) {
    for (uint16_t row = 0; row < FALLWATCH_WINDOW_SAMPLES; ++row) {
      const uint16_t sourceRow = (imuWindowWriteIndex + row) % FALLWATCH_WINDOW_SAMPLES;
      for (uint16_t channel = 0; channel < FALLWATCH_CHANNEL_COUNT; ++channel) {
        orderedInferenceWindow[row][channel] = imuWindow[sourceRow][channel];
      }
    }
    imuSamplesSinceInference = 0;
    float fallProbability = 0.0f;
    uint32_t inferenceMs = 0;
    if (fallwatchInference.infer(orderedInferenceWindow, fallProbability, inferenceMs)) {
      tinyMlOutputAvailable = true;
      latestFallProbability = fallProbability;
      tinyMlFallPrediction = fallProbability >= FALLWATCH_FALL_THRESHOLD;
      tinyMlInferenceMs = inferenceMs;
      handleFallPrediction(tinyMlFallPrediction, fallProbability, millis());
    } else {
      tinyMlOutputAvailable = false;
      imuWindowCount = 0;
      imuWindowWriteIndex = 0;
      Serial.println("TinyML inference failed; waiting for a fresh IMU window");
    }
  }
  if (Serial.availableForWrite() >= 100) {
    // Raw g and deg/s values provide labeled training data over the USB serial port.
    Serial.printf("IMU,%lu,%.6f,%.6f,%.6f,%.6f,%.6f,%.6f\n",
                  static_cast<unsigned long>(now), accelXG, accelYG, accelZG, gyroXDps, gyroYDps, gyroZDps);
  }
}

void enqueueTelemetrySnapshot() {
  if (telemetrySnapshotQueue == nullptr) return;
  TelemetrySnapshot snapshot{};
  snapshot.imuReady = imuReady;
  snapshot.imuHasSample = imuHasSample;
  snapshot.tinyMlOutputAvailable = tinyMlOutputAvailable;
  snapshot.tinyMlFallPrediction = tinyMlFallPrediction;
  portENTER_CRITICAL(&fallEventMux);
  snapshot.fallEventPending = fallEventPending;
  portEXIT_CRITICAL(&fallEventMux);
  snapshot.lastGoodImuSampleAt = lastGoodImuSampleAt;
  snapshot.tinyMlInferenceMs = tinyMlInferenceMs;
  snapshot.accelXG = accelXG;
  snapshot.accelYG = accelYG;
  snapshot.accelZG = accelZG;
  snapshot.gyroXDps = gyroXDps;
  snapshot.gyroYDps = gyroYDps;
  snapshot.gyroZDps = gyroZDps;
  snapshot.latestFallProbability = latestFallProbability;
  snapshot.fallEventConfidence = fallEventConfidence;
  snapshot.peripheralReadings = peripherals.readings();
  xQueueOverwrite(telemetrySnapshotQueue, &snapshot);
}

void serviceWifi() {
#if !FALLWATCH_HAS_SECRETS
  return;  // Sensor-only bring-up: never try to connect with example credentials.
#else
  const uint32_t now = millis();
  if (WiFi.status() == WL_CONNECTED) {
    wifiConnectPending = false;
    return;
  }
  // WiFi.begin() is asynchronous. Do not reapply station config while the
  // driver is still connecting; repeated begin() calls caused the ESP32 log
  // "sta is connecting, cannot set config" and destabilized this task.
  if (wifiConnectPending) {
    if (now - lastWifiAttemptAt < WIFI_CONNECT_TIMEOUT_MS) return;
    Serial.println("Wi-Fi connection timed out; cancelling attempt before retry");
    WiFi.disconnect(false, false);
    wifiConnectPending = false;
    lastWifiAttemptAt = now;  // Wait the reconnect interval before another begin().
    return;
  }
  if (lastWifiAttemptAt != 0 && now - lastWifiAttemptAt < RECONNECT_INTERVAL_MS) return;
  lastWifiAttemptAt = now;
  wifiConnectPending = true;
  Serial.println("Connecting to Wi-Fi...");
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
#endif
}

void serviceMqtt() {
#if !FALLWATCH_HAS_SECRETS
  return;
#else
  if (WiFi.status() != WL_CONNECTED || mqttClient.connected()) return;
  const uint32_t now = millis();
  if (lastMqttAttemptAt != 0 && now - lastMqttAttemptAt < RECONNECT_INTERVAL_MS) return;
  lastMqttAttemptAt = now;
  Serial.printf("Connecting to MQTT broker %s:%u...\n", MQTT_HOST, MQTT_PORT);
  JsonDocument will;
  will["status"] = "OFFLINE";
  will["firmware_version"] = FIRMWARE_VERSION;
  char willPayload[128];
  const size_t willSize = serializeJson(will, willPayload, sizeof(willPayload));
  if (willSize == 0 || willSize >= sizeof(willPayload)) {
    Serial.println("Could not prepare MQTT Last Will");
    return;
  }
  char statusTopic[MQTT_TOPIC_BUFFER_SIZE];
  if (!buildTopic(statusTopic, sizeof(statusTopic), "status")) return;
  // ArduinoMqttClient 0.1.8 returns 0 from beginWill() even when it succeeds;
  // validate the payload write and finalization instead of interpreting that value.
  mqttClient.beginWill(statusTopic, static_cast<unsigned short>(willSize), true, 1);
  const size_t willWritten = mqttClient.write(reinterpret_cast<const uint8_t *>(willPayload), willSize);
  if (willWritten != willSize) {
    Serial.printf("Could not buffer MQTT Last Will payload (%u/%u bytes)\n",
                  static_cast<unsigned>(willWritten), static_cast<unsigned>(willSize));
    mqttClient.stop();
    return;
  }
  if (mqttClient.endWill() != 1) {
    Serial.println("Could not finalize MQTT Last Will");
    mqttClient.stop();
    return;
  }
  // ArduinoMqttClient::connect() returns 1 on success and 0 on failure.
  // connectError() carries the MQTT CONNACK/error code when it fails.
  const int connected = mqttClient.connect(MQTT_HOST, MQTT_PORT);
  if (connected == 1) {
    Serial.println("Connected to MQTT broker");
    publishStatus("ONLINE");
  } else {
    Serial.printf("MQTT connection failed (error %d)\n", mqttClient.connectError());
  }
#endif
}

bool enqueueSosEvent(const char *eventId) {
  if (sosQueue == nullptr) return false;
  SosMessage message{};
  snprintf(message.eventId, sizeof(message.eventId), "%s", eventId);
  if (xQueueSend(sosQueue, &message, 0) != pdTRUE) {
    Serial.println("SOS queue full; event could not be queued");
    return false;
  }
  return true;
}

void serviceSerialSos() {
  while (Serial.available() > 0) {
    const char input = static_cast<char>(Serial.read());
    if (input == 's' || input == 'S') {
      char eventId[128];
      createMessageId(eventId, sizeof(eventId), "S", ++sosSequence);
      if (enqueueSosEvent(eventId)) peripherals.startAlert(millis());
    }
  }
}

void servicePhysicalSos() {
  const uint32_t now = millis();
  for (size_t index = 0; index < 2; ++index) {
    const int8_t pin = SOS_BUTTON_PINS[index];
    if (pin < 0) continue;
    const bool reading = digitalRead(pin);
    if (reading != sosButtonStableState[index] && now - sosButtonChangedAt[index] >= SOS_DEBOUNCE_MS) {
      sosButtonStableState[index] = reading;
      sosButtonChangedAt[index] = now;
      if (sosButtonStableState[index] == LOW) {
        char eventId[128];
        createMessageId(eventId, sizeof(eventId), "S", ++sosSequence);
        enqueueSosEvent(eventId);
        peripherals.startAlert(now);
      }
    }
  }
}

void serviceNetworkQueues(uint32_t now) {
  if (sosQueue != nullptr && now - lastSosAttemptAt >= SOS_RETRY_INTERVAL_MS) {
    SosMessage message{};
    if (xQueuePeek(sosQueue, &message, 0) == pdTRUE) {
      lastSosAttemptAt = now;
      if (publishSos(message.eventId)) xQueueReceive(sosQueue, &message, 0);
    }
  }

  ImuStreamSample imuSample{};
  if (imuStreamQueue != nullptr && xQueueReceive(imuStreamQueue, &imuSample, 0) == pdTRUE) {
    publishImuSample(imuSample);
  }

  if (telemetrySnapshotQueue != nullptr && now - lastTelemetryAt >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryAt = now;
    TelemetrySnapshot snapshot{};
    if (xQueuePeek(telemetrySnapshotQueue, &snapshot, 0) == pdTRUE) {
      publishTelemetry(snapshot);
    }
  }
}

void serviceSensorCycle() {
  serviceImu();
  servicePhysicalSos();
  serviceSerialSos();

  const uint32_t now = millis();
  bool fallActive;
  portENTER_CRITICAL(&fallEventMux);
  fallActive = fallEventPending;
  portEXIT_CRITICAL(&fallEventMux);
  peripherals.update(now, imuReady, WiFi.status() == WL_CONNECTED,
                     getMqttConnectedSnapshot(), fallActive);
  enqueueTelemetrySnapshot();
}

void sensorTask(void *) {
  TickType_t wakeTime = xTaskGetTickCount();
  const TickType_t period = pdMS_TO_TICKS(SENSOR_TASK_PERIOD_MS);
  for (;;) {
    serviceSensorCycle();
    vTaskDelayUntil(&wakeTime, period);
  }
}

void networkTask(void *) {
#if FALLWATCH_HAS_SECRETS
  const bool stationModeReady = WiFi.mode(WIFI_STA);
  Serial.printf("Wi-Fi station mode %s\n", stationModeReady ? "ready" : "failed");
  for (;;) {
    serviceWifi();
    serviceMqtt();
    if (mqttClient.connected()) {
      mqttClient.poll();
      serviceNetworkQueues(millis());
    }
    setMqttConnectedSnapshot(mqttClient.connected());
    vTaskDelay(pdMS_TO_TICKS(5));
  }
#endif
  vTaskDelete(nullptr);
}
}  // namespace

void setup() {
  Serial.begin(115200);
  delay(300);
  bootNonce = esp_random();
  Serial.printf("Pin map: MPU6050 SDA=GPIO%d/SCL=GPIO%d; MAX30102 SDA=GPIO%d/SCL=GPIO%d; SOS=GPIO%d; LED=GPIO%d; buzzer=GPIO%d; vibrator=GPIO%d\n",
                MPU6050_SDA_PIN, MPU6050_SCL_PIN, MAX30102_SDA_PIN, MAX30102_SCL_PIN,
                SOS_BUTTON_PIN, FALL_ALERT_LED_PIN, FALL_ALERT_BUZZER_PIN,
                FALL_ALERT_VIBRATOR_PIN);
#if FALLWATCH_HAS_SECRETS
  Serial.printf("FallWatch MQTT bridge · device %s\n", DEVICE_ID);
#else
  Serial.println("FallWatch sensor bring-up · secrets.h not found; Wi-Fi/MQTT disabled.");
#endif
  Serial.println("Experimental profile: MPU6050 samples at 5 Hz; a 2 s TinyML window contains 10 samples.");
  Serial.println("Fall detection at 5 Hz is not validated for safety; use the physical SOS as the emergency path.");
#if FALLWATCH_HAS_SECRETS
  Serial.println("Type S in Serial Monitor to publish a test SOS event.");
#else
  Serial.println("Copy secrets.example.h to secrets.h and configure Wi-Fi/MQTT before network upload.");
#endif
#if FALLWATCH_ENABLE_TINYML
  tinyMlReady = fallwatchInference.begin();
  Serial.println(tinyMlReady ? "TinyML model loaded" : "TinyML model unavailable; inference disabled");
#else
  Serial.println("TinyML inference is disabled; export a compatible model_data.h and rebuild to enable.");
#endif

#if FALLWATCH_HAS_SECRETS
  mqttClient.setId(DEVICE_ID);
  mqttClient.setUsernamePassword(MQTT_USERNAME, MQTT_PASSWORD);
  mqttClient.setKeepAliveInterval(30);
  mqttClient.setConnectionTimeout(5000);
#endif

  if (MPU6050_SDA_PIN >= 0 && MPU6050_SCL_PIN >= 0) {
    Wire.begin(MPU6050_SDA_PIN, MPU6050_SCL_PIN);
    Serial.printf("MPU6050 I2C started on SDA GPIO%d / SCL GPIO%d\n",
                  MPU6050_SDA_PIN, MPU6050_SCL_PIN);
  } else {
    Wire.begin();  // Use the selected ESP32-S3 board variant defaults.
    Serial.println("MPU6050 I2C started with board defaults; check actual SDA/SCL pins.");
  }
#if FALLWATCH_ENABLE_MAX30102
  if (MAX30102_SDA_PIN >= 0 && MAX30102_SCL_PIN >= 0) {
    Wire1.begin(MAX30102_SDA_PIN, MAX30102_SCL_PIN);
    Serial.printf("MAX30102 I2C started on SDA GPIO%d / SCL GPIO%d\n",
                  MAX30102_SDA_PIN, MAX30102_SCL_PIN);
  } else {
    Wire1.begin();
    Serial.println("MAX30102 I2C started with board defaults; check actual SDA/SCL pins.");
  }
#endif
  peripherals.begin();
  for (size_t index = 0; index < 2; ++index) {
    const int8_t pin = SOS_BUTTON_PINS[index];
    if (pin >= 0) {
      pinMode(pin, INPUT_PULLUP);
      sosButtonStableState[index] = digitalRead(pin);
      sosButtonChangedAt[index] = millis();
      Serial.printf("Physical SOS button enabled on GPIO %d (active low)\n", pin);
    }
  }
#if FALLWATCH_HAS_SECRETS
  telemetrySnapshotQueue = xQueueCreate(1, sizeof(TelemetrySnapshot));
  sosQueue = xQueueCreate(SOS_QUEUE_LENGTH, sizeof(SosMessage));
  imuStreamQueue = xQueueCreate(IMU_STREAM_QUEUE_LENGTH, sizeof(ImuStreamSample));
  if (telemetrySnapshotQueue == nullptr || sosQueue == nullptr || imuStreamQueue == nullptr) {
    Serial.printf("MQTT queue allocation incomplete (telemetry=%s, SOS=%s, IMU stream=%s)\n",
                  telemetrySnapshotQueue ? "ok" : "failed",
                  sosQueue ? "ok" : "failed",
                  imuStreamQueue ? "ok" : "failed");
  }
  if (xTaskCreatePinnedToCore(sensorTask, "FallWatchSensors", 8192, nullptr, 2, nullptr, 1) != pdPASS) {
    Serial.println("Could not start sensor task; Arduino loop fallback is active");
  } else {
    sensorTaskStarted = true;
    Serial.println("Sensor/SOS task started on core 1 with a 10 ms scheduler period");
  }
  if (xTaskCreatePinnedToCore(networkTask, "FallWatchNetwork", 8192, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("Could not start MQTT network task; sensor sampling will continue offline");
  } else {
    Serial.println("Wi-Fi/MQTT task started on core 0; telemetry is exchanged through FreeRTOS queues");
  }
#else
  if (xTaskCreatePinnedToCore(sensorTask, "FallWatchSensors", 8192, nullptr, 2, nullptr, 1) != pdPASS) {
    Serial.println("Could not start sensor task; Arduino loop fallback is active");
  } else {
    sensorTaskStarted = true;
    Serial.println("Sensor/SOS task started on core 1 with a 10 ms scheduler period");
  }
#endif
}

void loop() {
  if (!sensorTaskStarted) {
    serviceSensorCycle();
    delay(SENSOR_TASK_PERIOD_MS);
    return;
  }
  // Arduino loop is the low-priority idle fallback. Sensor work runs in
  // FallWatchSensors; yielding here keeps the FreeRTOS task responsive.
  vTaskDelay(pdMS_TO_TICKS(1000));
}
