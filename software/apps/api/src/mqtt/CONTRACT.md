# FallWatch MQTT contract V1

This is the shared contract for the ESP32 firmware, API subscriber, and demo publisher. The topic prefix remains configurable with `MQTT_TOPIC_PREFIX`; its default is `eldercare`.

## Topics and delivery

| Topic | Direction | QoS | Purpose |
|---|---|---:|---|
| `{prefix}/{device_id}/telemetry` | device → API | 1 | IMU sample and latest device/model state |
| `{prefix}/{device_id}/imu` | device → API → Socket.IO | 0 | High-rate MPU6050 samples for live display; ephemeral, not stored in PostgreSQL |
| `{prefix}/{device_id}/alert` | device → API | 1 | FALL or SOS event |
| `{prefix}/{device_id}/status` | device → API | 1 | ONLINE/OFFLINE state |

`device_id` uses only ASCII letters, digits, `_` and `-`, maximum 64 characters. The API derives it from the topic. Timestamps are ISO-8601 UTC. Numeric sensor values must be finite; unavailable sensors are `null` or omitted.

## Realtime IMU payload

The current experimental firmware profile samples the MPU6050 at a nominal 5 Hz and publishes every fifth valid sample (nominal 1 Hz) on the `imu` topic with QoS 0. The API validates the payload, derives `device_id` and `source` from the topic, adds `recorded_at`, then emits Socket.IO event `imu:sample`. Samples are not inserted into PostgreSQL and may be dropped during network congestion or disconnects. They are intended for a bounded live display buffer only, not model evaluation or durable history. TinyML windows and Serial CSV use the full nominal 5 Hz stream; fall-detection safety at this low rate is not validated.

```json
{
  "sample_id": "esp32s3-01-1a2b3c4d-I-42",
  "device_millis": 8400,
  "sample_rate_hz": 1,
  "ax": 0.15,
  "ay": -0.08,
  "az": 9.80,
  "gx": 0.02,
  "gy": 0.01,
  "gz": -0.03
}
```

Acceleration values use m/s² and angular velocity uses °/s. `device_millis` is the ESP32 monotonic millisecond counter and wraps at 32 bits; `sample_id` identifies a publication but QoS 0 does not retry it.

## Telemetry payload

```json
{
  "recorded_at": "2026-10-15T03:15:30.000Z",
  "message_id": "esp32s3-01-1a2b3c4d-T-42",
  "source": "DEVICE",
  "activity": "UNKNOWN",
  "prediction": "NORMAL",
  "confidence": null,
  "model_version": null,
  "inference_ms": null,
  "signal_quality": "GOOD",
  "fall_detected": false,
  "ax": 0.12,
  "ay": -0.08,
  "az": 9.71,
  "gx": 0.4,
  "gy": -0.2,
  "gz": 0.1,
  "heart_rate": null,
  "spo2": null,
  "battery_percent": null,
  "rssi": -61,
  "firmware_version": "0.1.0"
}
```

V1 fall inference is binary: `prediction` is the most recent rolling-window result (`NORMAL` or `FALL`), not an event by itself. `fall_detected: true` is a latched event pulse that the firmware keeps set until the API accepts a telemetry publication; only this pulse opens a FALL alert. `activity` is the separate activity-recognition field and remains one of `STANDING`, `WALKING`, `SITTING`, `LYING`, `FALL`, `UNKNOWN`; it may remain `UNKNOWN` until activity recognition is implemented. Do not claim model inference when `model_version` is null.

`message_id` is a stable, unique identifier for this telemetry publication and must be reused on QoS retransmission. Firmware creates IDs from its device ID, boot nonce and sequence; demo messages use UUIDs. The API stores a unique `(device_id, message_id)` key and ignores duplicates. It is optional only for compatibility with older senders.

`source` is `DEVICE` for a physical device and `SIMULATION` for generated/demo data. The MQTT broker namespace reserves IDs starting with `demo-` for simulations: telemetry on those topics must declare `source: SIMULATION`; telemetry on all other IDs must declare `source: DEVICE`. MQTT alerts/SOS and device status derive their source from the topic device ID, including when that is the first message that creates the database device record. The demo publisher rejects IDs outside `demo-*`, and firmware instructions prohibit the reserved prefix. Dashboard, reports and model evaluation must preserve this distinction. Simulation data must not be used to report model accuracy.

`signal_quality` is `GOOD`, `DEGRADED`, or `INVALID`; omit it or use `null` when firmware does not calculate signal quality. `confidence` is between 0 and 1 and may be null. `model_version` is a short model identifier or null when no model ran. `inference_ms` is the measured model invocation time in milliseconds, or `null` when inference did not run.

## Alert payload

```json
{"event_id":"esp32s3-01-1a2b3c4d-S-3","type":"SOS","message":"SOS button pressed","recorded_at":"2026-10-15T03:15:30.000Z"}
```

`type` is `FALL` or `SOS`. Device SOS remains independent from fall inference. Device alert payloads include a stable `event_id` reused on retransmission; the API enforces unique `(device_id, event_id)`. The field is optional for older clients. Status payloads contain `status` (`ONLINE` or `OFFLINE`), optional `firmware_version`, and optional `recorded_at`. Firmware should publish ONLINE retained and configure an OFFLINE retained Last Will on the same status topic.

## Compatibility and persistence

The current implementation keeps the existing `eldercare` topics and activity field so existing firmware/dashboard behavior remains compatible. Telemetry rows retain the validated full payload in `raw_payload`; normalized columns are used for queryable sensor and alert data. API validation rejects unrecognized fields. When adding fields, update this contract, the Zod schema, simulator and firmware together.

The API subscriber uses MQTT 5 persistent sessions with a stable `MQTT_CLIENT_ID` (default `fallwatch-api`) and defers the QoS 1 PUBACK until the validated message has been committed to PostgreSQL. It advertises `receiveMaximum=16` so at most 16 QoS 1/2 deliveries await acknowledgment concurrently; this bounds persistence work while the database is unavailable. Transient storage failures are retried with backoff while the message remains unacknowledged; malformed payloads receive a negative acknowledgment and are logged. QoS 0 remains best-effort. Stable IDs make a QoS 1 redelivery safe if the connection drops after commit but before the broker receives PUBACK. Older senders without IDs remain vulnerable to duplicates during that window. Use a distinct client ID for each concurrently running API replica.
