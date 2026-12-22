import dotenv from "dotenv";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const moduleDir = dirname(fileURLToPath(import.meta.url));
// Works from npm scripts and the compiled Docker image without depending on the caller's cwd.
dotenv.config({ path: resolve(moduleDir, "../../../.env") });

const environmentSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65_535).default(4000),
  DATABASE_URL: z.string().url().refine((value) => /^postgres(?:ql)?:\/\//.test(value), "must use postgres:// or postgresql://")
    .default("postgres://fallwatch:fallwatch@127.0.0.1:5432/fallwatch"),
  MQTT_URL: z.string().url().refine((value) => /^mqtts?:\/\//.test(value), "must use mqtt:// or mqtts://")
    .default("mqtt://127.0.0.1:1883"),
  MQTT_CLIENT_ID: z.string().trim().min(1).max(128).default("fallwatch-api"),
  MQTT_USERNAME: z.string().trim().min(1).optional(),
  MQTT_PASSWORD: z.string().min(1).optional(),
  MQTT_TOPIC_PREFIX: z.string().trim().min(1).max(128).default("eldercare"),
  JWT_SECRET: z.string().min(32, "must be at least 32 characters"),
  DEVICE_API_KEY: z.string().min(32, "must be at least 32 characters"),
  CORS_ORIGINS: z.string().optional(),
  TINYML_REPORT_PATH: z.string().trim().min(1).optional(),
}).superRefine((value, context) => {
  if (Boolean(value.MQTT_USERNAME) !== Boolean(value.MQTT_PASSWORD)) {
    context.addIssue({ code: "custom", path: ["MQTT_USERNAME"], message: "MQTT_USERNAME and MQTT_PASSWORD must be configured together" });
  }
  if (value.NODE_ENV === "production" && (!value.MQTT_USERNAME || !value.MQTT_PASSWORD)) {
    context.addIssue({ code: "custom", path: ["MQTT_USERNAME"], message: "MQTT credentials are required in production" });
  }
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(value.MQTT_TOPIC_PREFIX)) {
    context.addIssue({ code: "custom", path: ["MQTT_TOPIC_PREFIX"], message: "must contain topic levels made of letters, numbers, _ or -" });
  }
  if (value.NODE_ENV === "production" && !value.CORS_ORIGINS?.trim()) {
    context.addIssue({ code: "custom", path: ["CORS_ORIGINS"], message: "must list the allowed HTTPS web origin(s) in production" });
  }
});

const parsed = environmentSchema.safeParse(process.env);
if (!parsed.success) {
  const issues = parsed.error.issues.map(({ path, message }) => `${path.join(".") || "environment"}: ${message}`);
  throw new Error(`Invalid FallWatch API configuration:\n- ${issues.join("\n- ")}`);
}

const env = parsed.data;
const corsOrigins = (env.CORS_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173")
  .split(",").map((origin) => origin.trim()).filter(Boolean);
for (const origin of corsOrigins) {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(origin);
  } catch {
    throw new Error("Invalid FallWatch API configuration: CORS_ORIGINS must contain comma-separated origins");
  }
  if (parsedOrigin.origin !== origin || (env.NODE_ENV === "production" && parsedOrigin.protocol !== "https:")) {
    throw new Error("Invalid FallWatch API configuration: CORS_ORIGINS must contain valid origins (HTTPS in production)");
  }
}

export const config = {
  nodeEnv: env.NODE_ENV,
  apiPort: env.API_PORT,
  databaseUrl: env.DATABASE_URL,
  mqttUrl: env.MQTT_URL,
  mqttClientId: env.MQTT_CLIENT_ID,
  mqttUsername: env.MQTT_USERNAME,
  mqttPassword: env.MQTT_PASSWORD,
  mqttTopicPrefix: env.MQTT_TOPIC_PREFIX.replace(/^\/+|\/+$/g, ""),
  jwtSecret: env.JWT_SECRET,
  deviceApiKey: env.DEVICE_API_KEY,
  tinymlReportPath: env.TINYML_REPORT_PATH
    ? resolve(env.TINYML_REPORT_PATH)
    : resolve(moduleDir, "../../../../tinyml/reports/generated/pif_v2_mpu6050.json"),
  corsOrigins,
};
