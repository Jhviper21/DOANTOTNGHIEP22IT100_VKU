import type { api } from "./api";
import type { Alert, Device, FallEvent, Telemetry } from "./types";

type DashboardApi = Pick<typeof api, "devices" | "telemetry" | "events" | "health">;

// Resolve the device before requesting readings: an omitted filter returns all devices.
export async function loadDashboardData(client: DashboardApi, selectedDeviceId: string) {
  const [deviceResult, health] = await Promise.all([client.devices(), client.health()]);
  const devices = deviceResult.devices;
  const selected = devices.find((item) => item.device_id === selectedDeviceId);
  const realOnline = devices.find((item) => item.source !== "SIMULATION" && !item.device_id.startsWith("demo-") && item.online);
  const realDevice = devices.find((item) => item.source !== "SIMULATION" && !item.device_id.startsWith("demo-"));
  const preferred = realOnline ?? realDevice ?? devices[0] ?? null;
  // When a real device appears, leave the demo stream automatically so the main
  // dashboard starts showing physical sensor readings instead of synthetic data.
  const selectedIsSimulation = selected?.source === "SIMULATION" || selected?.device_id.startsWith("demo-");
  const device = selectedIsSimulation && realOnline
    ? realOnline
    : selected ?? preferred;
  let readings: Telemetry[] = [];
  let events: FallEvent[];
  if (device) {
    const [readingResult, eventResult] = await Promise.all([
      client.telemetry(device.device_id), client.events(device.device_id),
    ]);
    readings = readingResult.readings;
    events = eventResult.events;
  } else {
    events = (await client.events()).events;
  }
  return { devices, device, readings, events, health };
}

export function isSimulationData(
  device: Pick<Device, "device_id" | "source"> | null,
  reading?: Pick<Telemetry, "source"> | null,
) {
  return device?.source === "SIMULATION" || Boolean(device?.device_id.startsWith("demo-")) || reading?.source === "SIMULATION";
}

export function imuSignalStatus(
  device: Pick<Device, "device_id" | "online" | "source"> | null,
  reading?: Pick<Telemetry, "signal_quality" | "source" | "ax" | "ay" | "az" | "gx" | "gy" | "gz"> | null,
) {
  if (isSimulationData(device, reading)) return { label: "Simulated · not a physical sensor", tone: "simulated" };
  if (!device) return { label: "No device", tone: "unknown" };
  if (!device.online) return { label: "Device offline", tone: "offline" };
  if (reading?.signal_quality === "GOOD") {
    const accel = [reading.ax, reading.ay, reading.az];
    const gyro = [reading.gx, reading.gy, reading.gz];
    if (accel.some((value) => typeof value !== "number" || !Number.isFinite(value)) ||
        gyro.some((value) => typeof value !== "number" || !Number.isFinite(value))) {
      return { label: "IMU sample is missing axes", tone: "warning" };
    }
    const accelValues = accel as number[];
    const gyroValues = gyro as number[];
    const accelerationMagnitude = Math.hypot(...accelValues);
    if (accelerationMagnitude < 0.5) {
      return { label: "Acceleration is near zero · check the sensor", tone: "warning" };
    }
    if (accelValues.some((value) => Math.abs(value) > 4 * 9.80665 * 1.1)) {
      return { label: "Acceleration is outside the configured ±4 g range", tone: "warning" };
    }
    if (gyroValues.some((value) => Math.abs(value) > 550)) {
      return { label: "Gyroscope is outside the configured ±500°/s range", tone: "warning" };
    }
    return { label: "MPU6050 signal detected", tone: "good" };
  }
  if (reading?.signal_quality === "DEGRADED") return { label: "MPU6050 signal degraded", tone: "warning" };
  if (reading?.signal_quality === "INVALID") return { label: "Could not read an MPU6050 sample", tone: "invalid" };
  return { label: "Device has not reported IMU quality", tone: "unknown" };
}

export function aiModelStatus(
  device: Pick<Device, "device_id" | "source"> | null,
  reading?: Pick<Telemetry, "source" | "prediction" | "model_version" | "confidence" | "inference_ms" | "recorded_at"> | null,
) {
  if (isSimulationData(device, reading)) return { state: "Simulated data", tone: "simulated", prediction: null, modelVersion: null, confidence: null, inferenceMs: null, recordedAt: reading?.recorded_at ?? null };
  if (!reading) return { state: "No telemetry received", tone: "unknown", prediction: null, modelVersion: null, confidence: null, inferenceMs: null, recordedAt: null };
  if (!reading.model_version || !reading.prediction) return { state: "No model output", tone: "unknown", prediction: null, modelVersion: reading.model_version ?? null, confidence: null, inferenceMs: null, recordedAt: reading.recorded_at };
  return {
    state: "Device output received",
    tone: "received",
    prediction: reading.prediction,
    modelVersion: reading.model_version,
    confidence: reading.confidence ?? null,
    inferenceMs: reading.inference_ms ?? null,
    recordedAt: reading.recorded_at,
  };
}

export function alertConfidence(alert: Pick<Alert, "source" | "confidence">) {
  return alert.source === "SIMULATION" ? null : alert.confidence;
}

export function notificationContent(event: Pick<FallEvent, "event_type" | "source">) {
  const label = event.event_type === "SOS" ? "SOS alert" : "Fall detected";
  return event.source === "SIMULATION"
    ? { title: `SIMULATED · ${label}`, body: "Simulated event, not an alert from a physical device." }
    : { title: `FallWatch · ${label}`, body: "" };
}

// Invalidating on selection changes/logout also prevents in-flight errors from resurfacing.
export function createRequestGuard() {
  let generation = 0;
  return {
    begin() {
      const request = ++generation;
      return () => request === generation;
    },
    invalidate() { generation++; },
  };
}
