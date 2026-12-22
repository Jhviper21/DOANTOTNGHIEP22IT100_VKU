import { randomUUID } from "node:crypto";
import mqtt from "mqtt";
import { io, type Socket } from "socket.io-client";
import { config } from "../config.js";
import { pool } from "../db/pool.js";

function assertLocalTarget(value: string, label: string) {
  const hostname = new URL(value).hostname;
  if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname)) {
    throw new Error(`${label} must point to localhost for the simulation smoke test`);
  }
}

function waitForSocket(socket: Socket) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Socket.IO connection timed out")), 5_000);
    socket.once("connect", () => { clearTimeout(timer); resolve(); });
    socket.once("connect_error", (error) => { clearTimeout(timer); reject(error); });
  });
}

function waitForDeviceTelemetry(socket: Socket, deviceId: string, timeoutMs: number) {
  return new Promise<Record<string, unknown> | null>((resolve) => {
    const finish = (event: Record<string, unknown> | null) => {
      clearTimeout(timer);
      socket.off("telemetry", onTelemetry);
      resolve(event);
    };
    const onTelemetry = (event: Record<string, unknown>) => {
      if (event.device_id === deviceId) finish(event);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("telemetry", onTelemetry);
  });
}

function waitForDeviceAlert(socket: Socket, deviceId: string, type: "FALL" | "SOS", timeoutMs: number) {
  return new Promise<Record<string, unknown> | null>((resolve) => {
    const finish = (event: Record<string, unknown> | null) => {
      clearTimeout(timer);
      socket.off("alert", onAlert);
      resolve(event);
    };
    const onAlert = (event: Record<string, unknown>) => {
      if (event.device_id === deviceId && event.type === type) finish(event);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("alert", onAlert);
  });
}

function waitForDeviceStatus(socket: Socket, deviceId: string, status: "ONLINE" | "OFFLINE", timeoutMs: number) {
  return new Promise<Record<string, unknown> | null>((resolve) => {
    const finish = (event: Record<string, unknown> | null) => {
      clearTimeout(timer);
      socket.off("device:status", onStatus);
      resolve(event);
    };
    const onStatus = (event: Record<string, unknown>) => {
      if (event.device_id === deviceId && event.status === status) finish(event);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("device:status", onStatus);
  });
}

function waitForResolvedAlert(socket: Socket, alertId: string, timeoutMs: number) {
  return new Promise<Record<string, unknown> | null>((resolve) => {
    const finish = (event: Record<string, unknown> | null) => {
      clearTimeout(timer);
      socket.off("alert:resolved", onResolved);
      resolve(event);
    };
    const onResolved = (event: Record<string, unknown>) => {
      if (String(event.id) === alertId) finish(event);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    socket.on("alert:resolved", onResolved);
  });
}

function publishQos1(client: mqtt.MqttClient, topic: string, payload: string, retain = false) {
  return new Promise<void>((resolve, reject) => {
    client.publish(topic, payload, { qos: 1, retain }, (error) => error ? reject(error) : resolve());
  });
}

function waitForMqttConnect(client: mqtt.MqttClient, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      client.off("connect", onConnect);
      client.off("error", onError);
      if (error) reject(error);
      else resolve();
    };
    const onConnect = () => finish();
    const onError = (error: Error) => finish(error);
    const timer = setTimeout(() => finish(new Error("MQTT connection timed out")), timeoutMs);
    client.once("connect", onConnect);
    client.once("error", onError);
  });
}

async function main() {
  if (process.env.FALLWATCH_E2E_ALLOW_WRITE !== "1" || config.nodeEnv === "production") {
    throw new Error("Set FALLWATCH_E2E_ALLOW_WRITE=1 and use NODE_ENV=development/test to write simulation telemetry");
  }
  assertLocalTarget(config.databaseUrl, "DATABASE_URL");
  assertLocalTarget(config.mqttUrl, "MQTT_URL");
  const email = process.env.E2E_ADMIN_EMAIL?.trim();
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!email || !password) throw new Error("Set E2E_ADMIN_EMAIL and E2E_ADMIN_PASSWORD for an existing local admin account");

  const apiUrl = `http://127.0.0.1:${config.apiPort}`;
  const login = await fetch(`${apiUrl}/api/v1/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  if (!login.ok) throw new Error(`Admin login failed with HTTP ${login.status}`);
  const { token } = await login.json() as { token?: string };
  if (!token) throw new Error("Admin login response did not include a token");

  const client = mqtt.connect(config.mqttUrl, {
    username: config.mqttUsername,
    password: config.mqttPassword,
    connectTimeout: 5_000,
    reconnectPeriod: 0,
  });
  let socket: Socket | undefined;
  let willClient: mqtt.MqttClient | undefined;
  let deviceId = "";
  let willDeviceId = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("MQTT connection timed out")), 5_000);
      client.once("connect", () => { clearTimeout(timer); resolve(); });
      client.once("error", (error) => { clearTimeout(timer); reject(error); });
    });
    socket = io(apiUrl, { auth: { token }, reconnection: false, timeout: 5_000 });
    await waitForSocket(socket);

    deviceId = `demo-e2e-${randomUUID().replaceAll("-", "")}`;
    // SOS is the first packet: the repository must create this demo device as SIMULATION immediately.
    const sosRealtime = waitForDeviceAlert(socket, deviceId, "SOS", 5_000);
    await publishQos1(client, `${config.mqttTopicPrefix}/${deviceId}/alert`, JSON.stringify({
      event_id: `${deviceId}-S-1`, type: "SOS", message: "Simulation SOS smoke event", confidence: 0.99,
    }));
    const sosEvent = await sosRealtime;
    const demoDevice = await pool.query<{ source: string }>("SELECT source FROM devices WHERE device_id=$1", [deviceId]);
    if (!sosEvent || sosEvent.source !== "SIMULATION" || sosEvent.confidence !== null || demoDevice.rows[0]?.source !== "SIMULATION") {
      throw new Error("An initial SOS from the demo namespace must persist and broadcast as SIMULATION");
    }
    const registerDemoResponse = await fetch(`${apiUrl}/api/v1/devices`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ device_id: deviceId, display_name: "E2E simulated device" }),
    });
    if (registerDemoResponse.status !== 201) throw new Error(`Registering the demo device failed with HTTP ${registerDemoResponse.status}`);
    const registeredDemo = await registerDemoResponse.json() as { device: { source?: string } };
    if (registeredDemo.device.source !== "SIMULATION") throw new Error("Device registration changed the demo namespace provenance");
    const storedSos = await pool.query<{ count: number; source: string; confidence: number | null }>(
      `SELECT COUNT(*)::int AS count, MIN(source) AS source, MIN(confidence) AS confidence
       FROM alerts WHERE device_id=$1 AND type='SOS'`, [deviceId],
    );
    if (storedSos.rows[0]?.count !== 1 || storedSos.rows[0]?.source !== "SIMULATION" || storedSos.rows[0]?.confidence !== null) {
      throw new Error("Demo MQTT SOS was not stored once with SIMULATION source and null confidence");
    }

    const restEventId = `${deviceId}-REST-SOS-1`;
    const restAlertPayload = {
      device_id: deviceId,
      event_id: restEventId,
      type: "SOS",
      message: "Simulation REST SOS smoke event",
      confidence: 0.99,
    };
    const restAlertRealtime = waitForDeviceAlert(socket, deviceId, "SOS", 5_000);
    const restAlertResponse = await fetch(`${apiUrl}/api/v1/alerts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-key": config.deviceApiKey },
      body: JSON.stringify(restAlertPayload),
    });
    if (restAlertResponse.status !== 201) throw new Error(`REST alert creation failed with HTTP ${restAlertResponse.status}`);
    const restAlertResult = await restAlertResponse.json() as { id: string; duplicate: boolean };
    const restAlertEvent = await restAlertRealtime;
    if (!restAlertResult.id || restAlertResult.duplicate || restAlertEvent?.source !== "SIMULATION" || restAlertEvent.confidence !== null) {
      throw new Error("REST alert did not derive SIMULATION provenance or clear the submitted confidence");
    }
    const duplicateRestRealtime = waitForDeviceAlert(socket, deviceId, "SOS", 500);
    const duplicateRestResponse = await fetch(`${apiUrl}/api/v1/alerts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-key": config.deviceApiKey },
      body: JSON.stringify(restAlertPayload),
    });
    const duplicateRestResult = await duplicateRestResponse.json() as { id: string; duplicate: boolean };
    if (duplicateRestResponse.status !== 200 || duplicateRestResult.id !== restAlertResult.id || !duplicateRestResult.duplicate || await duplicateRestRealtime) {
      throw new Error("Duplicate REST alert was not idempotent or was broadcast again");
    }
    const storedRestAlert = await pool.query<{ count: number; source: string; confidence: number | null }>(
      `SELECT COUNT(*)::int AS count, MIN(source) AS source, MIN(confidence) AS confidence
       FROM alerts WHERE device_id=$1 AND source_event_id=$2`, [deviceId, restEventId],
    );
    if (storedRestAlert.rows[0]?.count !== 1 || storedRestAlert.rows[0]?.source !== "SIMULATION" || storedRestAlert.rows[0]?.confidence !== null) {
      throw new Error("REST simulation alert was not stored once with SIMULATION source and null confidence");
    }

    const restMessageId = `${deviceId}-REST-T-1`;
    const restTelemetryPayload = {
      device_id: deviceId,
      message_id: restMessageId,
      source: "SIMULATION",
      activity: "WALKING",
      fall_detected: false,
      prediction: "NORMAL",
      confidence: 0.99,
      model_version: "synthetic-rest-model",
      inference_ms: 1,
      ax: 0.2,
      ay: -0.1,
      az: 9.7,
    };
    const restTelemetryRealtime = waitForDeviceTelemetry(socket, deviceId, 5_000);
    const restTelemetryResponse = await fetch(`${apiUrl}/api/v1/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-key": config.deviceApiKey },
      body: JSON.stringify(restTelemetryPayload),
    });
    if (restTelemetryResponse.status !== 201) throw new Error(`REST telemetry creation failed with HTTP ${restTelemetryResponse.status}`);
    const restTelemetryEvent = await restTelemetryRealtime;
    if (!restTelemetryEvent || restTelemetryEvent.message_id !== restMessageId || restTelemetryEvent.source !== "SIMULATION" ||
        restTelemetryEvent.prediction !== null || restTelemetryEvent.confidence !== null ||
        restTelemetryEvent.model_version !== null || restTelemetryEvent.inference_ms !== null) {
      throw new Error("REST simulation telemetry did not preserve sensor data and clear synthetic AI metrics in realtime");
    }
    const duplicateRestTelemetryEvent = waitForDeviceTelemetry(socket, deviceId, 500);
    const duplicateRestTelemetryResponse = await fetch(`${apiUrl}/api/v1/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-key": config.deviceApiKey },
      body: JSON.stringify(restTelemetryPayload),
    });
    const duplicateRestTelemetry = await duplicateRestTelemetryResponse.json() as { duplicate: boolean };
    if (duplicateRestTelemetryResponse.status !== 200 || !duplicateRestTelemetry.duplicate || await duplicateRestTelemetryEvent) {
      throw new Error("Duplicate REST telemetry was not idempotent or was broadcast again");
    }
    const storedRestTelemetry = await pool.query<{ count: number; prediction: string | null; confidence: number | null; model_version: string | null; inference_ms: number | null; payload_ai_metrics_null: boolean }>(
      `SELECT COUNT(*)::int AS count, MIN(prediction) AS prediction, MIN(confidence) AS confidence,
              MIN(model_version) AS model_version, MIN(inference_ms) AS inference_ms,
              BOOL_AND(raw_payload->'prediction'='null'::jsonb AND raw_payload->'confidence'='null'::jsonb
                AND raw_payload->'model_version'='null'::jsonb AND raw_payload->'inference_ms'='null'::jsonb) AS payload_ai_metrics_null
       FROM telemetry WHERE device_id=$1 AND message_id=$2`, [deviceId, restMessageId],
    );
    if (storedRestTelemetry.rows[0]?.count !== 1 || storedRestTelemetry.rows[0]?.prediction !== null ||
        storedRestTelemetry.rows[0]?.confidence !== null || storedRestTelemetry.rows[0]?.model_version !== null ||
        storedRestTelemetry.rows[0]?.inference_ms !== null || storedRestTelemetry.rows[0]?.payload_ai_metrics_null !== true) {
      throw new Error("REST simulation telemetry was not stored once with null AI metrics, including raw_payload");
    }

    const messageId = `${deviceId}-T-1`;
    const payload = JSON.stringify({
      message_id: messageId,
      source: "SIMULATION",
      activity: "WALKING",
      prediction: "NORMAL",
      confidence: 0.99,
      model_version: "synthetic-model",
      inference_ms: 1,
      signal_quality: "GOOD",
      fall_detected: false,
      ax: 0.12,
      ay: -0.08,
      az: 9.71,
      gx: 0.4,
      gy: -0.2,
      gz: 0.1,
      heart_rate: null,
      spo2: null,
      battery_percent: null,
      rssi: -61,
      firmware_version: "e2e-smoke",
    });
    const realtime = waitForDeviceTelemetry(socket, deviceId, 5_000);
    const topic = `${config.mqttTopicPrefix}/${deviceId}/telemetry`;
    await publishQos1(client, topic, payload);
    const event = await realtime;
    if (!event) throw new Error("Socket.IO telemetry event timed out");
    if (event.device_id !== deviceId || event.message_id !== messageId || event.source !== "SIMULATION" || event.ax !== 0.12 ||
        event.prediction !== null || event.confidence !== null || event.model_version !== null || event.inference_ms !== null) {
      throw new Error("Realtime simulation telemetry did not preserve sensor data and clear synthetic AI metrics");
    }

    const possibleDuplicate = waitForDeviceTelemetry(socket, deviceId, 500);
    await publishQos1(client, topic, payload);
    const duplicateEvent = await possibleDuplicate;
    if (duplicateEvent) throw new Error(`Duplicate telemetry produced a second event: ${String(duplicateEvent.message_id)}`);
    const stored = await pool.query<{ count: number; source: string; ax: number; prediction: string | null; confidence: number | null; model_version: string | null; inference_ms: number | null; payload_ai_metrics_null: boolean }>(
      `SELECT COUNT(*)::int AS count, MIN(source) AS source, MIN(ax) AS ax,
              MIN(prediction) AS prediction, MIN(confidence) AS confidence,
              MIN(model_version) AS model_version, MIN(inference_ms) AS inference_ms,
              BOOL_AND(raw_payload->'prediction'='null'::jsonb AND raw_payload->'confidence'='null'::jsonb
                AND raw_payload->'model_version'='null'::jsonb AND raw_payload->'inference_ms'='null'::jsonb) AS payload_ai_metrics_null
       FROM telemetry WHERE device_id=$1 AND message_id=$2`, [deviceId, messageId],
    );
    if (stored.rows[0]?.count !== 1 || stored.rows[0]?.source !== "SIMULATION" || Number(stored.rows[0]?.ax) !== 0.12 ||
        stored.rows[0]?.prediction !== null || stored.rows[0]?.confidence !== null || stored.rows[0]?.model_version !== null ||
        stored.rows[0]?.inference_ms !== null || stored.rows[0]?.payload_ai_metrics_null !== true) {
      throw new Error("PostgreSQL did not store one simulation row with preserved sensor data and null AI metrics, including raw_payload");
    }

    const fallMessageId = `${deviceId}-T-2`;
    const simulatedFall = {
      ...JSON.parse(payload) as Record<string, unknown>,
      message_id: fallMessageId,
      activity: "FALL",
      fall_detected: true,
    };
    const fallRealtime = waitForDeviceTelemetry(socket, deviceId, 5_000);
    const alertRealtime = waitForDeviceAlert(socket, deviceId, "FALL", 5_000);
    await publishQos1(client, topic, JSON.stringify(simulatedFall));
    const [fallTelemetry, fallAlert] = await Promise.all([fallRealtime, alertRealtime]);
    if (fallTelemetry?.message_id !== fallMessageId || fallTelemetry.source !== "SIMULATION" || !fallAlert) {
      throw new Error("Simulation fall telemetry did not produce the expected labeled realtime alert");
    }
    const simulatedAlert = await pool.query<{ count: number; id: string | null; source: string; confidence: number | null }>(
      `SELECT COUNT(*)::int AS count, MIN(id)::text AS id, MIN(source) AS source, MIN(confidence) AS confidence
       FROM alerts WHERE device_id=$1 AND type='FALL'`, [deviceId],
    );
    const alertId = simulatedAlert.rows[0]?.id;
    if (simulatedAlert.rows[0]?.count !== 1 || !alertId || simulatedAlert.rows[0]?.source !== "SIMULATION" || simulatedAlert.rows[0]?.confidence !== null) {
      throw new Error("Simulation fall alert was not stored once with SIMULATION source and null confidence");
    }
    const resolvedRealtime = waitForResolvedAlert(socket, alertId, 5_000);
    const resolveResponse = await fetch(`${apiUrl}/api/v1/alerts/${alertId}/resolve`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!resolveResponse.ok) throw new Error(`Admin alert resolution failed with HTTP ${resolveResponse.status}`);
    const { alert: resolved } = await resolveResponse.json() as { alert: { id: string; status: string } };
    const resolvedEvent = await resolvedRealtime;
    if (resolved.id !== alertId || resolved.status !== "RESOLVED" || resolvedEvent?.status !== "RESOLVED") {
      throw new Error("Alert resolution was not persisted or published over Socket.IO");
    }

    const today = await pool.query<{ date: string }>("SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS date");
    const filters = new URLSearchParams({ device_id: deviceId, from_date: today.rows[0]!.date, to_date: today.rows[0]!.date });
    const activitiesResponse = await fetch(`${apiUrl}/api/v1/activities?${filters}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!activitiesResponse.ok) throw new Error(`Filtered activity history failed with HTTP ${activitiesResponse.status}`);
    const { activities } = await activitiesResponse.json() as { activities: Array<{ device_id: string; activity: string; source: string; confidence: number | null }> };
    if (activities.length !== 2 || activities.some((item) => item.device_id !== deviceId || item.source !== "SIMULATION" || item.confidence !== null) ||
        !activities.some((item) => item.activity === "WALKING") || !activities.some((item) => item.activity === "FALL")) {
      throw new Error("Filtered activity history did not preserve the two simulation records and null confidence");
    }

    const statusTopic = `${config.mqttTopicPrefix}/${deviceId}/status`;
    const offlineStatus = waitForDeviceStatus(socket, deviceId, "OFFLINE", 5_000);
    await publishQos1(client, statusTopic, JSON.stringify({ status: "OFFLINE", firmware_version: "e2e-status-check" }), true);
    if (!(await offlineStatus)) throw new Error("Retained OFFLINE transition was not forwarded to Socket.IO");
    const onlineStatus = waitForDeviceStatus(socket, deviceId, "ONLINE", 5_000);
    await publishQos1(client, statusTopic, JSON.stringify({ status: "ONLINE", firmware_version: "e2e-status-check" }), true);
    if (!(await onlineStatus)) throw new Error("Retained ONLINE transition was not forwarded to Socket.IO");
    const duplicateOnlineStatus = waitForDeviceStatus(socket, deviceId, "ONLINE", 500);
    await publishQos1(client, statusTopic, JSON.stringify({ status: "ONLINE", firmware_version: "e2e-status-check" }), true);
    if (await duplicateOnlineStatus) throw new Error("Repeated ONLINE status was broadcast without a state transition");
    const finalOfflineStatus = waitForDeviceStatus(socket, deviceId, "OFFLINE", 5_000);
    await publishQos1(client, statusTopic, JSON.stringify({ status: "OFFLINE", firmware_version: "e2e-status-check" }), true);
    if (!(await finalOfflineStatus)) throw new Error("Final OFFLINE transition was not forwarded to Socket.IO");
    const storedStatus = await pool.query<{ status: string; firmware_version: string; source: string }>(
      "SELECT status,firmware_version,source FROM devices WHERE device_id=$1", [deviceId],
    );
    if (storedStatus.rows[0]?.status !== "OFFLINE" || storedStatus.rows[0]?.firmware_version !== "e2e-status-check" || storedStatus.rows[0]?.source !== "SIMULATION") {
      throw new Error("Device status or firmware version was not persisted from MQTT");
    }

    willDeviceId = `demo-e2e-will-${randomUUID().replaceAll("-", "")}`;
    const willTopic = `${config.mqttTopicPrefix}/${willDeviceId}/status`;
    willClient = mqtt.connect(config.mqttUrl, {
      clientId: `fallwatch-e2e-will-${randomUUID().replaceAll("-", "")}`,
      username: config.mqttUsername,
      password: config.mqttPassword,
      protocolVersion: 4, // Match ArduinoMqttClient's MQTT 3.1.1 transport.
      connectTimeout: 5_000,
      reconnectPeriod: 0,
      will: {
        topic: willTopic,
        payload: JSON.stringify({ status: "OFFLINE", firmware_version: "e2e-last-will" }),
        qos: 1,
        retain: true,
      },
    });
    await waitForMqttConnect(willClient, 5_000);
    willClient.on("error", (error) => console.warn("Last Will probe MQTT client error:", error.message));
    const willOnline = waitForDeviceStatus(socket, willDeviceId, "ONLINE", 5_000);
    await publishQos1(willClient, willTopic, JSON.stringify({ status: "ONLINE", firmware_version: "e2e-last-will" }), true);
    if (!(await willOnline)) throw new Error("Last Will probe did not become ONLINE before the connection drop");
    const willOffline = waitForDeviceStatus(socket, willDeviceId, "OFFLINE", 5_000);
    await new Promise<void>((resolve) => willClient!.end(true, {}, () => resolve()));
    if (!(await willOffline)) throw new Error("Broker Last Will was not forwarded as an OFFLINE transition after an abrupt MQTT disconnect");
    const storedWillStatus = await pool.query<{ status: string; firmware_version: string; source: string }>(
      "SELECT status,firmware_version,source FROM devices WHERE device_id=$1", [willDeviceId],
    );
    if (storedWillStatus.rows[0]?.status !== "OFFLINE" || storedWillStatus.rows[0]?.firmware_version !== "e2e-last-will" || storedWillStatus.rows[0]?.source !== "SIMULATION") {
      throw new Error("Broker Last Will OFFLINE status was not persisted with the device firmware version");
    }

    const physicalProbeId = `esp32s3-e2e-${randomUUID().replaceAll("-", "")}`;
    const mislabeledTelemetry = {
      ...JSON.parse(payload) as Record<string, unknown>,
      message_id: `${physicalProbeId}-T-1`,
    };
    const unexpectedTelemetry = waitForDeviceTelemetry(socket, physicalProbeId, 400);
    await publishQos1(client, `${config.mqttTopicPrefix}/${physicalProbeId}/telemetry`, JSON.stringify(mislabeledTelemetry));
    if (await unexpectedTelemetry) throw new Error("SIMULATION telemetry on a physical-device namespace was broadcast");
    const rejectedDevice = await pool.query("SELECT 1 FROM devices WHERE device_id=$1", [physicalProbeId]);
    if (rejectedDevice.rowCount !== 0) throw new Error("SIMULATION telemetry on a physical-device namespace was persisted");

    const restPhysicalProbeId = `esp32s3-rest-e2e-${randomUUID().replaceAll("-", "")}`;
    const restSourceMismatch = await fetch(`${apiUrl}/api/v1/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-key": config.deviceApiKey },
      body: JSON.stringify({ ...JSON.parse(payload) as Record<string, unknown>, device_id: restPhysicalProbeId }),
    });
    if (restSourceMismatch.status !== 400) throw new Error(`REST accepted SIMULATION data on a physical namespace (HTTP ${restSourceMismatch.status})`);
    const rejectedRestDevice = await pool.query("SELECT 1 FROM devices WHERE device_id=$1", [restPhysicalProbeId]);
    if (rejectedRestDevice.rowCount !== 0) throw new Error("REST SIMULATION telemetry on a physical namespace was persisted");
    console.info("PASS MQTT and REST ingestion; source provenance and simulation AI metric clearing; telemetry/alert deduplication; PostgreSQL history; authenticated Socket.IO; alert resolution; retained ONLINE/OFFLINE status and MQTT 3.1.1 Last Will");
  } finally {
    socket?.disconnect();
    if (willClient) await new Promise<void>((resolve) => willClient!.end(true, {}, () => resolve()));
    await new Promise<void>((resolve) => client.end(true, {}, () => resolve()));
    if (deviceId) await pool.query("DELETE FROM devices WHERE device_id=$1", [deviceId]);
    if (willDeviceId) await pool.query("DELETE FROM devices WHERE device_id=$1", [willDeviceId]);
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error("FallWatch E2E smoke failed:", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
