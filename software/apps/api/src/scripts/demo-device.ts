import mqtt from "mqtt";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";

const deviceId = process.env.DEMO_DEVICE_ID ?? "demo-sim-01";
if (!/^demo-[A-Za-z0-9_-]{1,59}$/.test(deviceId)) {
  throw new Error("DEMO_DEVICE_ID must use the reserved demo-* namespace (up to 64 characters)");
}
const intervalMs = Number(process.env.DEMO_INTERVAL_MS ?? 5_000);
const activities = ["STANDING", "WALKING", "SITTING", "LYING"] as const;
const client = mqtt.connect(config.mqttUrl, {
  username: config.mqttUsername,
  password: config.mqttPassword,
  reconnectPeriod: 2_000,
});

let tick = 0;
let battery = 94;

client.on("connect", () => {
  console.info(`Publishing synthetic MQTT readings for ${deviceId}; stop with Ctrl+C.`);
});
client.on("error", (error) => console.error("MQTT demo error:", error.message));

const timer = setInterval(() => {
  const fall = tick > 0 && tick % 12 === 0;
  battery = Math.max(10, battery - Math.random() * 0.15);
  const activity = fall ? "FALL" : activities[Math.floor(tick / 3) % activities.length];
  const payload = {
    message_id: randomUUID().replaceAll("-", ""),
    recorded_at: new Date().toISOString(),
    source: "SIMULATION",
    activity,
    prediction: null,
    confidence: null,
    model_version: null,
    signal_quality: "GOOD",
    fall_detected: fall,
    heart_rate: Math.round(66 + Math.random() * 30),
    spo2: Math.round(95 + Math.random() * 4),
    battery_percent: Number(battery.toFixed(1)),
    rssi: -72 + Math.floor(Math.random() * 25),
  };
  const topic = `${config.mqttTopicPrefix}/${deviceId}/telemetry`;
  client.publish(topic, JSON.stringify(payload), { qos: 1 }, (error) => {
    if (error) console.error("Publish failed:", error.message);
    else console.info(`${activity} · synthetic reading sent`);
  });
  tick += 1;
}, Math.max(intervalMs, 1_000));

function stop() {
  clearInterval(timer);
  client.end(true, {}, () => process.exit(0));
}

process.on("SIGINT", stop);
process.on("SIGTERM", stop);
