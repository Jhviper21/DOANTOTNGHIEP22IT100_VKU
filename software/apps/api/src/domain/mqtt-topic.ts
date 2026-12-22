import { deviceIdSchema } from "./telemetry.js";

export type MqttMessageKind = "telemetry" | "imu" | "alert" | "sos" | "status";

export function parseMqttDeviceTopic(topic: string, configuredPrefix: string) {
  const prefix = configuredPrefix.split("/").filter(Boolean);
  const parts = topic.split("/");
  if (parts.slice(0, prefix.length).join("/") !== prefix.join("/") || parts.length !== prefix.length + 2) return null;

  const deviceId = deviceIdSchema.safeParse(parts[prefix.length]);
  const kind = parts[prefix.length + 1];
  if (!deviceId.success || !["telemetry", "imu", "alert", "sos", "status"].includes(kind ?? "")) return null;
  return { deviceId: deviceId.data, kind: kind as MqttMessageKind };
}
