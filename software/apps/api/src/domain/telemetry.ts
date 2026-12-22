import { z } from "zod";

export const deviceIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

export const telemetrySchema = z.object({
  device_id: deviceIdSchema,
  message_id: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  recorded_at: z.coerce.date().optional(),
  source: z.enum(["DEVICE", "SIMULATION"]).default("DEVICE"),
  prediction: z.enum(["NORMAL", "FALL"]).nullable().optional(),
  model_version: z.string().trim().max(64).nullable().optional(),
  signal_quality: z.enum(["GOOD", "DEGRADED", "INVALID"]).nullable().optional(),
  activity: z.enum(["STANDING", "WALKING", "SITTING", "LYING", "FALL", "UNKNOWN"]).default("UNKNOWN"),
  fall_detected: z.boolean().default(false),
  confidence: z.number().min(0).max(1).nullable().optional(),
  inference_ms: z.number().int().min(0).max(10_000).nullable().optional(),
  ax: z.number().finite().nullable().optional(),
  ay: z.number().finite().nullable().optional(),
  az: z.number().finite().nullable().optional(),
  gx: z.number().finite().nullable().optional(),
  gy: z.number().finite().nullable().optional(),
  gz: z.number().finite().nullable().optional(),
  firmware_version: z.string().trim().max(32).optional(),
  heart_rate: z.number().min(0).max(250).nullable().optional(),
  spo2: z.number().min(0).max(100).nullable().optional(),
  battery_percent: z.number().min(0).max(100).nullable().optional(),
  rssi: z.number().int().min(-150).max(0).nullable().optional(),
}).strict();

// High-rate IMU samples are ephemeral realtime events, never persisted as telemetry rows.
export const imuSampleSchema = z.object({
  sample_id: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/),
  device_millis: z.number().int().min(0).max(4_294_967_295),
  sample_rate_hz: z.number().int().min(1).max(100),
  ax: z.number().finite(),
  ay: z.number().finite(),
  az: z.number().finite(),
  gx: z.number().finite(),
  gy: z.number().finite(),
  gz: z.number().finite(),
}).strict();

export const sosSchema = z.object({
  device_id: deviceIdSchema,
  event_id: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  message: z.string().trim().max(240).default("SOS button pressed"),
  recorded_at: z.coerce.date().optional(),
}).strict();

export const acknowledgeSchema = z.object({
  acknowledged_by: z.string().trim().min(1).max(120).default("Caregiver"),
});

export const deviceStatusSchema = z.object({
  status: z.enum(["ONLINE", "OFFLINE"]),
  firmware_version: z.string().trim().max(32).optional(),
  recorded_at: z.coerce.date().optional(),
}).strict();

export const alertSchema = z.object({
  event_id: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/).optional(),
  type: z.enum(["FALL", "SOS"]),
  confidence: z.number().min(0).max(1).nullable().optional(),
  message: z.string().trim().max(240).default("Alert received from device"),
  recorded_at: z.coerce.date().optional(),
}).strict();

export type TelemetryInput = z.infer<typeof telemetrySchema>;
export type SosInput = z.infer<typeof sosSchema>;

export function sanitizeSimulationTelemetry(input: TelemetryInput): TelemetryInput {
  if (input.source !== "SIMULATION") return input;
  return { ...input, prediction: null, confidence: null, model_version: null, inference_ms: null };
}

export function sanitizeSimulationAlert<T extends { confidence?: number | null }>(input: T, source: "DEVICE" | "CAREGIVER" | "SIMULATION"): T {
  return source === "SIMULATION" ? { ...input, confidence: null } : input;
}
