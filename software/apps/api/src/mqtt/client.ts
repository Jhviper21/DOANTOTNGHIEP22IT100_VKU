import mqtt, { type MqttClient } from "mqtt";
import { config } from "../config.js";
import { alertSchema, deviceStatusSchema, imuSampleSchema, sanitizeSimulationAlert, sanitizeSimulationTelemetry, sosSchema, telemetrySchema } from "../domain/telemetry.js";
import { mqttSubscriptionsReady } from "../domain/mqtt-readiness.js";
import { acknowledgeAfterPersistence } from "../domain/mqtt-ack.js";
import { parseMqttDeviceTopic } from "../domain/mqtt-topic.js";
import { mqttSourceForDevice, mqttSourceMatchesDevice } from "../domain/mqtt-source.js";
import { saveAlert, saveSos, saveTelemetry, setDeviceStatus } from "../db/telemetry-repository.js";
import { publishRealtime } from "../realtime.js";

let client: MqttClient | null = null;
let connected = false;

class InvalidMqttMessageError extends Error {}

export function startMqtt() {
  if (client) return;
  client = mqtt.connect(config.mqttUrl, {
    clientId: config.mqttClientId,
    username: config.mqttUsername,
    password: config.mqttPassword,
    reconnectPeriod: 2_000,
    connectTimeout: 10_000,
    clean: false,
    protocolVersion: 5,
    // Bound unacknowledged QoS 1/2 work so a database outage cannot fan out
    // an unbounded number of persistence retry loops.
    properties: { sessionExpiryInterval: 24 * 60 * 60, receiveMaximum: 16 },
    customHandleAcks: (topic, message, _packet, acknowledge) => {
      acknowledgeAfterPersistence(
        () => processWithRetry(topic, message),
        (error) => {
          if (error instanceof InvalidMqttMessageError) console.error(`Rejected MQTT message on ${topic}: ${error.message}`);
          return error instanceof InvalidMqttMessageError;
        },
        acknowledge,
      );
    },
  });

  client.on("connect", () => {
    connected = false;
    const topics = [
      `${config.mqttTopicPrefix}/+/telemetry`,
      `${config.mqttTopicPrefix}/+/alert`,
      `${config.mqttTopicPrefix}/+/status`,
    ];
    const activeClient = client;
    activeClient?.subscribe(topics, { qos: 1 }, (error, granted) => {
      if (client !== activeClient || !activeClient?.connected) return;
      if (!mqttSubscriptionsReady(error, granted, topics)) {
        connected = false;
        console.error("MQTT subscription is not ready; each topic must be granted QoS 1 or 2:", error?.message ?? granted);
        return;
      }
      connected = true;
      console.info("MQTT subscribed:", topics.join(", "));
    });
    const imuTopic = `${config.mqttTopicPrefix}/+/imu`;
    activeClient?.subscribe(imuTopic, { qos: 0 }, (error, granted) => {
      if (client !== activeClient || !activeClient?.connected) return;
      if (error || !granted?.some((item) => item.topic === imuTopic && item.qos === 0)) {
        console.error("MQTT could not subscribe to the best-effort IMU stream:", error?.message ?? granted);
        return;
      }
      console.info("MQTT subscribed to realtime IMU stream (QoS 0):", imuTopic);
    });
  });
  client.on("reconnect", () => { connected = false; });
  client.on("close", () => { connected = false; });
  client.on("error", (error) => console.error("MQTT error:", error.message));
  client.on("message", (topic, message, packet) => {
    // QoS 1 is processed and acknowledged by customHandleAcks only after commit.
    // QoS 0 has no acknowledgment and remains best-effort by definition.
    if (packet.qos === 0) void processMessage(topic, message).catch((error: unknown) => {
      console.error(`Ignored QoS 0 MQTT message on ${topic}:`, error);
    });
  });
}

export function mqttStatus() {
  return { configured: Boolean(config.mqttUrl), connected };
}

export function stopMqtt() {
  if (!client) return Promise.resolve();
  const activeClient = client;
  client = null;
  connected = false;
  return new Promise<void>((resolve) => activeClient.end(true, {}, () => resolve()));
}

async function processMessage(topic: string, bytes: Buffer) {
  const parsedTopic = parseMqttDeviceTopic(topic, config.mqttTopicPrefix);
  if (!parsedTopic) throw new InvalidMqttMessageError("Unexpected topic shape or invalid device ID");
  const { deviceId, kind } = parsedTopic;

  let raw: unknown;
  try {
    raw = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw new InvalidMqttMessageError("Payload is not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new InvalidMqttMessageError("Payload must be a JSON object");
  if (kind === "imu") {
    const parsed = imuSampleSchema.safeParse(raw);
    if (!parsed.success) throw new InvalidMqttMessageError(parsed.error.issues.map((issue) => issue.message).join("; "));
    const source = mqttSourceForDevice(deviceId);
    publishRealtime("imu:sample", {
      device_id: deviceId,
      source,
      ...parsed.data,
      recorded_at: new Date(),
    });
    return;
  }
  const payload = { ...(raw as Record<string, unknown>), device_id: deviceId };
  if (kind === "telemetry") {
    const parsed = telemetrySchema.safeParse(payload);
    if (!parsed.success) throw new InvalidMqttMessageError(parsed.error.issues.map((issue) => issue.message).join("; "));
    if (!mqttSourceMatchesDevice(deviceId, parsed.data.source)) {
      throw new InvalidMqttMessageError("Telemetry source must match the device namespace (demo-* is SIMULATION; all other IDs are DEVICE)");
    }
    const telemetry = sanitizeSimulationTelemetry(parsed.data);
    const result = await saveTelemetry(telemetry);
    if (result.duplicate) return;
    publishRealtime("telemetry", { ...telemetry, id: result.id, event_created: result.event_created });
    if (result.event_created) publishRealtime("alert", { device_id: deviceId, type: "FALL", source: telemetry.source, status: "UNRESOLVED", occurred_at: telemetry.recorded_at ?? new Date() });
    console.info(`Stored MQTT telemetry from ${deviceId} (row ${result.id})`);
  } else if (kind === "sos") {
    const parsed = sosSchema.safeParse(payload);
    if (!parsed.success) throw new InvalidMqttMessageError(parsed.error.issues.map((issue) => issue.message).join("; "));
    const source = mqttSourceForDevice(deviceId);
    const result = await saveSos(parsed.data, source);
    if (result.duplicate) return;
    publishRealtime("alert", { device_id: deviceId, type: "SOS", message: parsed.data.message, source, status: "UNRESOLVED", occurred_at: parsed.data.recorded_at ?? new Date() });
    console.warn(`SOS received from ${deviceId}`);
  } else if (kind === "alert") {
    const parsed = alertSchema.safeParse(raw);
    if (!parsed.success) throw new InvalidMqttMessageError(parsed.error.issues.map((issue) => issue.message).join("; "));
    const source = mqttSourceForDevice(deviceId);
    const alert = sanitizeSimulationAlert({ ...parsed.data, device_id: deviceId }, source);
    const result = await saveAlert(alert, source);
    if (result.duplicate) return;
    publishRealtime("alert", { ...alert, device_id: deviceId, source, id: result.id, status: "UNRESOLVED", occurred_at: parsed.data.recorded_at ?? new Date() });
    console.warn(`${parsed.data.type} received from ${deviceId} (alert ${result.id})`);
  } else {
    const parsed = deviceStatusSchema.safeParse(raw);
    if (!parsed.success) throw new InvalidMqttMessageError(parsed.error.issues.map((issue) => issue.message).join("; "));
    const statusChanged = await setDeviceStatus(deviceId, parsed.data.status, parsed.data.recorded_at ?? new Date(), parsed.data.firmware_version);
    if (!statusChanged) return;
    publishRealtime("device:status", { device_id: deviceId, status: parsed.data.status, source: mqttSourceForDevice(deviceId), recorded_at: parsed.data.recorded_at ?? new Date(), firmware_version: parsed.data.firmware_version });
    console.info(`Device ${deviceId} is ${parsed.data.status}`);
  }
}

async function processWithRetry(topic: string, message: Buffer) {
  let delayMs = 500;
  while (true) {
    try {
      await processMessage(topic, message);
      return;
    } catch (error) {
      if (error instanceof InvalidMqttMessageError) throw error;
      console.error(`MQTT persistence failed on ${topic}; retaining message and retrying in ${delayMs}ms:`, error);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(delayMs * 2, 30_000);
    }
  }
}
