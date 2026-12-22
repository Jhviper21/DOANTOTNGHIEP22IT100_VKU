export type MqttDataSource = "DEVICE" | "SIMULATION";

// Reserve demo-* for generated publishers. Firmware documentation forbids this prefix.
export function mqttSourceForDevice(deviceId: string): MqttDataSource {
  return deviceId.startsWith("demo-") ? "SIMULATION" : "DEVICE";
}

export function mqttSourceMatchesDevice(deviceId: string, source: MqttDataSource): boolean {
  return mqttSourceForDevice(deviceId) === source;
}
