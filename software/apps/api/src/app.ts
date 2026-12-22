import cors from "cors";
import express, { type ErrorRequestHandler } from "express";
import helmet from "helmet";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { pool } from "./db/pool.js";
import { resolveAlert, saveAlert, saveSos, saveTelemetry } from "./db/telemetry-repository.js";
import { alertSchema, deviceIdSchema, sanitizeSimulationAlert, sanitizeSimulationTelemetry, sosSchema, telemetrySchema } from "./domain/telemetry.js";
import { parseTelemetryCursor } from "./domain/telemetry-cursor.js";
import { parseActivityFilters } from "./domain/activity-filters.js";
import { mqttSourceForDevice, mqttSourceMatchesDevice } from "./domain/mqtt-source.js";
import { mqttStatus } from "./mqtt/client.js";
import { createAccessToken, createUserSchema, hashPassword, loginSchema, registerSchema, verifyPassword } from "./domain/auth.js";
import { requireAdmin, requireAuth, requireDeviceKey } from "./http/auth-middleware.js";
import { publishRealtime, revokeUserRealtime } from "./realtime.js";
import { config } from "./config.js";
import { triggerCaregiverSos } from "./domain/sos-trigger.js";
import { loadTinyMlTrainingReport } from "./domain/tinyml-report.js";

export const app = express();
app.disable("x-powered-by");
app.use(helmet());
app.use(cors({ origin: config.nodeEnv === "production" ? config.corsOrigins : true }));
app.use(express.json({ limit: "32kb" }));

app.get("/api/v1/health", async (_request, response) => {
  const mqtt = mqttStatus();
  try {
    await pool.query("SELECT 1");
    const ready = mqtt.connected;
    response.status(ready ? 200 : 503).json({
      status: ready ? "ok" : "degraded", service: "fallwatch-api", database: "connected", mqtt,
    });
  } catch {
    response.status(503).json({ status: "unavailable", service: "fallwatch-api", database: "disconnected", mqtt });
  }
});

app.post("/api/v1/auth/login", async (request, response) => {
  const parsed = loginSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid email or password" });
  const result = await pool.query("SELECT id,name,email,password_hash,role,active FROM users WHERE email=$1", [parsed.data.email]);
  const user = result.rows[0];
  if (!user || !user.active || !(await verifyPassword(parsed.data.password, user.password_hash))) {
    return response.status(401).json({ error: "Incorrect email or password" });
  }
  const session = { id: String(user.id), name: user.name, email: user.email, role: user.role as "ADMIN" | "CAREGIVER" };
  response.json({ token: createAccessToken(session), user: session });
});

app.post("/api/v1/auth/register", async (request, response) => {
  const parsed = registerSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid registration details", details: parsed.error.flatten() });
  try {
    const passwordHash = await hashPassword(parsed.data.password);
    const result = await pool.query(
      "INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,'CAREGIVER') RETURNING id,name,email,role",
      [parsed.data.name, parsed.data.email, passwordHash],
    );
    const row = result.rows[0];
    const user = { id: String(row.id), name: row.name as string, email: row.email as string, role: "CAREGIVER" as const };
    response.status(201).json({ token: createAccessToken(user), user });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return response.status(409).json({ error: "Email is already in use" });
    throw error;
  }
});

app.get("/api/v1/auth/me", requireAuth, (request, response) => response.json({ user: request.user }));

app.get("/api/v1/tinyml/report", requireAuth, async (_request, response) => {
  response.setHeader("Cache-Control", "no-store");
  response.json(await loadTinyMlTrainingReport());
});

app.get("/api/v1/users", requireAuth, requireAdmin, async (_request, response) => {
  const result = await pool.query("SELECT id,name,email,role,active,created_at FROM users ORDER BY created_at DESC");
  response.json({ users: result.rows });
});

app.post("/api/v1/users", requireAuth, requireAdmin, async (request, response) => {
  const parsed = createUserSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid user details", details: parsed.error.flatten() });
  try {
    const passwordHash = await hashPassword(parsed.data.password);
    const result = await pool.query(
      "INSERT INTO users(name,email,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,name,email,role,active,created_at",
      [parsed.data.name, parsed.data.email, passwordHash, parsed.data.role],
    );
    response.status(201).json({ user: result.rows[0] });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return response.status(409).json({ error: "Email is already in use" });
    throw error;
  }
});

app.patch("/api/v1/users/:id/active", requireAuth, requireAdmin, async (request, response) => {
  const id = z.string().regex(/^[1-9][0-9]*$/).safeParse(request.params.id);
  const body = z.object({ active: z.boolean() }).strict().safeParse(request.body);
  if (!id.success || !body.success) return response.status(400).json({ error: "Invalid account update request" });
  if (id.data === request.user!.id && !body.data.active) return response.status(400).json({ error: "You cannot deactivate the account you are currently signed in to" });
  const result = await pool.query(
    `UPDATE users SET active=$2,updated_at=NOW() WHERE id=$1
       AND ($2 OR role <> 'ADMIN' OR EXISTS(SELECT 1 FROM users other WHERE other.role='ADMIN' AND other.active AND other.id<>users.id))
     RETURNING id,name,email,role,active,created_at`, [id.data, body.data.active],
  );
  if (!result.rows[0]) return response.status(409).json({ error: "Account not found, or this is the last active administrator" });
  if (!body.data.active) revokeUserRealtime(id.data);
  response.json({ user: result.rows[0] });
});

app.get("/api/v1/devices/latest", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT d.device_id, d.display_name, d.last_seen, d.status, d.firmware_version, d.source,
            COALESCE(d.status='ONLINE' AND d.last_seen <= NOW() AND NOW() - d.last_seen <= INTERVAL '30 seconds', FALSE) AS online,
            t.activity, t.fall_detected, t.heart_rate, t.spo2, t.battery_percent, t.rssi,
            t.prediction, t.model_version, t.signal_quality, t.inference_ms
     FROM devices d
     LEFT JOIN LATERAL (
       SELECT activity, fall_detected, heart_rate, spo2, battery_percent, rssi, prediction, model_version, signal_quality, inference_ms
       FROM telemetry WHERE device_id = d.device_id ORDER BY recorded_at DESC, id DESC LIMIT 1
     ) t ON TRUE
     WHERE ($1='ADMIN' OR d.user_id=$2)
     ORDER BY d.last_seen DESC NULLS LAST LIMIT 1`, [request.user!.role, request.user!.id],
  );
  response.json({ device: result.rows[0] ?? null });
});

app.get("/api/v1/devices", requireAuth, async (request, response) => {
  const result = await pool.query(
    `SELECT d.device_id,d.display_name,d.user_id,d.status,d.firmware_version,d.last_seen,d.created_at,d.source,
      COALESCE(d.status='ONLINE' AND d.last_seen <= NOW() AND NOW()-d.last_seen <= INTERVAL '30 seconds',FALSE) AS online,
      t.activity,t.fall_detected,t.heart_rate,t.spo2,t.battery_percent,t.rssi,t.prediction,t.model_version,t.signal_quality,t.inference_ms
     FROM devices d LEFT JOIN LATERAL (SELECT activity,fall_detected,heart_rate,spo2,battery_percent,rssi,prediction,model_version,signal_quality,inference_ms
       FROM telemetry WHERE device_id=d.device_id ORDER BY recorded_at DESC,id DESC LIMIT 1) t ON TRUE
     WHERE ($1='ADMIN' OR d.user_id=$2)
     ORDER BY d.created_at DESC`, [request.user!.role, request.user!.id],
  );
  response.json({ devices: result.rows });
});

app.post("/api/v1/devices", requireAuth, async (request, response) => {
  const parsed = z.object({
    device_id: deviceIdSchema,
    display_name: z.string().trim().min(1).max(120).optional(),
    user_id: z.string().regex(/^[1-9][0-9]*$/).optional(),
  }).strict().safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid device details", details: parsed.error.flatten() });
  if (parsed.data.user_id && request.user!.role !== "ADMIN") return response.status(403).json({ error: "Only administrators can assign a device to another account" });
  if (parsed.data.user_id) {
    const owner = await pool.query("SELECT 1 FROM users WHERE id=$1 AND active=TRUE", [parsed.data.user_id]);
    if (!owner.rowCount) return response.status(400).json({ error: "The assigned account does not exist or is disabled" });
  }
  const ownerId = request.user!.role === "ADMIN" ? parsed.data.user_id ?? null : request.user!.id;
  const source = mqttSourceForDevice(parsed.data.device_id);
  try {
    const result = await pool.query(
      `INSERT INTO devices(device_id,display_name,user_id,source) VALUES($1,$2,$3,$4)
       ON CONFLICT(device_id) DO UPDATE SET
         display_name=COALESCE(EXCLUDED.display_name,devices.display_name),
         user_id=COALESCE(devices.user_id,EXCLUDED.user_id),
         source=EXCLUDED.source
       WHERE devices.user_id IS NULL OR devices.user_id=EXCLUDED.user_id
       RETURNING device_id,display_name,user_id,status,firmware_version,last_seen,created_at,source`,
      [parsed.data.device_id, parsed.data.display_name ?? null, ownerId, source],
    );
    if (!result.rows[0]) return response.status(409).json({ error: "The device is already assigned to another account" });
    response.status(201).json({ device: result.rows[0] });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") return response.status(409).json({ error: "Device ID already exists" });
    throw error;
  }
});

app.patch("/api/v1/devices/:deviceId", requireAuth, async (request, response) => {
  const deviceId = deviceIdSchema.safeParse(request.params.deviceId);
  const body = z.object({ display_name: z.string().trim().min(1).max(120) }).strict().safeParse(request.body);
  if (!deviceId.success || !body.success) return response.status(400).json({ error: "Invalid device details" });
  const result = await pool.query(
    `UPDATE devices SET display_name=$2 WHERE device_id=$1 AND ($3='ADMIN' OR user_id=$4)
     RETURNING device_id,display_name,user_id,status,firmware_version,last_seen`,
    [deviceId.data, body.data.display_name, request.user!.role, request.user!.id],
  );
  if (!result.rows[0]) return response.status(404).json({ error: "Device not found" });
  response.json({ device: result.rows[0] });
});

app.get("/api/v1/telemetry", requireAuth, async (request, response) => {
  const limit = parseLimit(request.query.limit, 48, 500);
  const device = request.query.device_id ? deviceIdSchema.safeParse(request.query.device_id) : null;
  if (device && !device.success) return response.status(400).json({ error: "Invalid device_id" });
  const cursor = parseTelemetryCursor(request.query.before_recorded_at, request.query.before_id);
  if (cursor === false) return response.status(400).json({ error: "Invalid telemetry cursor" });
  const deviceId = device?.success ? device.data : null;
  const result = await pool.query(
    `SELECT t.* FROM telemetry t JOIN devices d ON d.device_id=t.device_id
     WHERE ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR t.device_id=$3)
       AND ($4::timestamptz IS NULL OR (t.recorded_at,t.id) < ($4::timestamptz,$5::bigint))
     ORDER BY t.recorded_at DESC,t.id DESC LIMIT $6`,
    [request.user!.role, request.user!.id, deviceId, cursor?.recorded_at ?? null, cursor?.id ?? null, limit + 1],
  );
  const hasMore = result.rows.length > limit;
  const page = result.rows.slice(0, limit);
  const oldest = page.at(-1);
  response.json({
    readings: page.reverse(),
    has_more: hasMore,
    next_cursor: hasMore && oldest ? { recorded_at: oldest.recorded_at, id: String(oldest.id) } : null,
  });
});

app.get("/api/v1/telemetry/:deviceId", requireAuth, async (request, response) => {
  const device = deviceIdSchema.safeParse(request.params.deviceId);
  if (!device.success) return response.status(400).json({ error: "Invalid device_id" });
  const limit = parseLimit(request.query.limit, 100, 1000);
  const result = await pool.query(
    `SELECT t.* FROM telemetry t JOIN devices d ON d.device_id=t.device_id
     WHERE t.device_id=$1 AND ($2='ADMIN' OR d.user_id=$3)
     ORDER BY t.recorded_at DESC,t.id DESC LIMIT $4`,
    [device.data, request.user!.role, request.user!.id, limit],
  );
  if (result.rows.length === 0) {
    const deviceExists = await pool.query(`SELECT 1 FROM devices WHERE device_id=$1 AND ($2='ADMIN' OR user_id=$3)`, [device.data, request.user!.role, request.user!.id]);
    if (!deviceExists.rowCount) return response.status(404).json({ error: "Device not found" });
  }
  response.json({ readings: result.rows.reverse() });
});

app.get("/api/v1/activities/:deviceId", requireAuth, async (request, response) => {
  const device = deviceIdSchema.safeParse(request.params.deviceId);
  if (!device.success) return response.status(400).json({ error: "Invalid device_id" });
  const limit = parseLimit(request.query.limit, 100, 1000);
  const result = await pool.query(
    `SELECT a.* FROM activities a JOIN devices d ON d.device_id=a.device_id
     WHERE a.device_id=$1 AND ($2='ADMIN' OR d.user_id=$3)
     ORDER BY a.started_at DESC,a.id DESC LIMIT $4`,
    [device.data, request.user!.role, request.user!.id, limit],
  );
  response.json({ activities: result.rows });
});

app.get("/api/v1/events", requireAuth, async (request, response) => {
  const limit = parseLimit(request.query.limit, 50, 200);
  const parsedDevice = request.query.device_id === undefined ? null : deviceIdSchema.safeParse(request.query.device_id);
  if (parsedDevice && !parsedDevice.success) return response.status(400).json({ error: "Invalid device_id" });
  const deviceId = parsedDevice?.success ? parsedDevice.data : null;
  const result = await pool.query(
    `SELECT a.id::text, a.device_id, a.type AS event_type, a.occurred_at,
      COALESCE(a.message,a.type) AS details, a.resolved_at AS acknowledged_at,
      u.name AS acknowledged_by, a.source FROM alerts a
     LEFT JOIN users u ON u.id=a.resolved_by
     WHERE ($1='ADMIN' OR EXISTS(SELECT 1 FROM devices d WHERE d.device_id=a.device_id AND d.user_id=$2))
       AND ($3::text IS NULL OR a.device_id=$3)
     ORDER BY a.occurred_at DESC,a.id DESC LIMIT $4`, [request.user!.role, request.user!.id, deviceId, limit],
  );
  response.json({ events: result.rows });
});

app.get("/api/v1/alerts", requireAuth, async (request, response) => {
  const limit = parseLimit(request.query.limit, 50, 500);
  const status = request.query.status === "RESOLVED" ? "RESOLVED" : request.query.status === "UNRESOLVED" ? "UNRESOLVED" : null;
  const parsedDevice = request.query.device_id === undefined ? null : deviceIdSchema.safeParse(request.query.device_id);
  if (parsedDevice && !parsedDevice.success) return response.status(400).json({ error: "Invalid device_id" });
  const deviceId = parsedDevice?.success ? parsedDevice.data : null;
  const result = await pool.query(
    `SELECT a.id,a.device_id,a.type,a.confidence,a.status,a.occurred_at,a.resolved_at,
      u.name AS resolved_by_name,a.source,a.message FROM alerts a LEFT JOIN users u ON u.id=a.resolved_by
     WHERE ($1::text IS NULL OR a.status=$1)
       AND ($2='ADMIN' OR EXISTS(SELECT 1 FROM devices d WHERE d.device_id=a.device_id AND d.user_id=$3))
       AND ($4::text IS NULL OR a.device_id=$4)
     ORDER BY a.occurred_at DESC,a.id DESC LIMIT $5`, [status, request.user!.role, request.user!.id, deviceId, limit],
  );
  response.json({ alerts: result.rows });
});

app.get("/api/v1/alerts/:deviceId", requireAuth, async (request, response) => {
  const device = deviceIdSchema.safeParse(request.params.deviceId);
  if (!device.success) return response.status(400).json({ error: "Invalid device_id" });
  const result = await pool.query(
    `SELECT a.* FROM alerts a JOIN devices d ON d.device_id=a.device_id
     WHERE a.device_id=$1 AND ($2='ADMIN' OR d.user_id=$3) ORDER BY a.occurred_at DESC,a.id DESC LIMIT 500`,
    [device.data, request.user!.role, request.user!.id],
  );
  if (!result.rowCount) {
    const deviceExists = await pool.query(`SELECT 1 FROM devices WHERE device_id=$1 AND ($2='ADMIN' OR user_id=$3)`, [device.data, request.user!.role, request.user!.id]);
    if (!deviceExists.rowCount) return response.status(404).json({ error: "Device not found" });
  }
  response.json({ alerts: result.rows });
});

app.patch("/api/v1/alerts/:id/resolve", requireAuth, async (request, response) => {
  const id = z.string().regex(/^[1-9][0-9]*$/).safeParse(request.params.id);
  if (!id.success) return response.status(400).json({ error: "Invalid alert ID" });
  const alert = await resolveAlert(id.data, request.user!);
  if (!alert) return response.status(404).json({ error: "Unresolved alert not found" });
  publishRealtime("alert:resolved", alert);
  response.json({ alert });
});

app.post("/api/v1/alerts", requireDeviceKey, async (request, response) => {
  const parsed = z.object({ device_id: deviceIdSchema, ...alertSchema.shape }).strict().safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid alert payload", details: parsed.error.flatten() });
  const source = mqttSourceForDevice(parsed.data.device_id);
  const alert = sanitizeSimulationAlert(parsed.data, source);
  const result = await saveAlert(alert, source);
  if (result.duplicate) return response.status(200).json({ accepted: true, ...result });
  publishRealtime("alert", { ...alert, source, id: result.id, status: "UNRESOLVED" });
  response.status(201).json({ accepted: true, ...result });
});

app.get("/api/v1/activities", requireAuth, async (request, response) => {
  const limit = parseLimit(request.query.limit, 100, 500);
  const filters = parseActivityFilters(request.query.device_id, request.query.from_date, request.query.to_date);
  if (filters === false) return response.status(400).json({ error: "Invalid activity filter" });
  const result = await pool.query(
    `SELECT a.id,a.device_id,a.activity,a.confidence,a.started_at,a.ended_at,a.source FROM activities a
     JOIN devices d ON d.device_id=a.device_id
     WHERE ($1='ADMIN' OR d.user_id=$2)
       AND ($3::text IS NULL OR a.device_id=$3)
       AND ($4::date IS NULL OR a.started_at >= $4::date)
       AND ($5::date IS NULL OR a.started_at < $5::date + INTERVAL '1 day')
     ORDER BY a.started_at DESC,a.id DESC LIMIT $6`,
    [request.user!.role, request.user!.id, filters.deviceId, filters.fromDate, filters.toDate, limit],
  );
  response.json({ activities: result.rows });
});

app.get("/api/v1/system-events", requireAuth, async (request, response) => {
  const limit = parseLimit(request.query.limit, 100, 500);
  const result = await pool.query(`SELECT e.id,e.device_id,e.event_type,e.message,e.created_at
    FROM system_events e LEFT JOIN devices d ON d.device_id=e.device_id
    WHERE ($1='ADMIN' OR (e.device_id IS NOT NULL AND d.user_id=$2))
    ORDER BY e.created_at DESC,e.id DESC LIMIT $3`, [request.user!.role, request.user!.id, limit]);
  response.json({ system_events: result.rows });
});

app.get("/api/v1/statistics/overview", requireAuth, async (request, response) => {
  const parsedDevice = request.query.device_id === undefined ? null : deviceIdSchema.safeParse(request.query.device_id);
  if (parsedDevice && !parsedDevice.success) return response.status(400).json({ error: "Invalid device_id" });
  const deviceId = parsedDevice?.success ? parsedDevice.data : null;
  const result = await pool.query(`SELECT
    (SELECT COUNT(*) FROM devices d WHERE d.source='DEVICE' AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS devices_total,
    (SELECT COUNT(*) FROM devices d WHERE d.source='DEVICE' AND d.status='ONLINE' AND d.last_seen <= NOW() AND d.last_seen >= NOW()-INTERVAL '30 seconds' AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS devices_online,
    (SELECT COUNT(*) FROM activities a JOIN devices d ON d.device_id=a.device_id WHERE a.source <> 'SIMULATION' AND a.activity <> 'UNKNOWN' AND a.started_at >= CURRENT_DATE AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS activities_today,
    (SELECT COUNT(*) FROM alerts a JOIN devices d ON d.device_id=a.device_id WHERE a.source <> 'SIMULATION' AND a.occurred_at >= CURRENT_DATE AND a.type='FALL' AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS falls_today,
    (SELECT COUNT(*) FROM alerts a JOIN devices d ON d.device_id=a.device_id WHERE a.source <> 'SIMULATION' AND a.occurred_at >= CURRENT_DATE AND a.type='SOS' AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS sos_today,
    (SELECT COUNT(*) FROM alerts a JOIN devices d ON d.device_id=a.device_id WHERE a.source <> 'SIMULATION' AND a.status='UNRESOLVED' AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)) AS unresolved_alerts`, [request.user!.role, request.user!.id, deviceId]);
  response.json({ statistics: result.rows[0] });
});

app.get("/api/v1/statistics/activities", requireAuth, async (request, response) => {
  const parsedDevice = request.query.device_id === undefined ? null : deviceIdSchema.safeParse(request.query.device_id);
  if (parsedDevice && !parsedDevice.success) return response.status(400).json({ error: "Invalid device_id" });
  const deviceId = parsedDevice?.success ? parsedDevice.data : null;
  const result = await pool.query(`SELECT a.activity,COUNT(*)::int AS count FROM activities a JOIN devices d ON d.device_id=a.device_id
    WHERE a.source <> 'SIMULATION' AND a.activity <> 'UNKNOWN' AND a.started_at >= CURRENT_DATE AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)
    GROUP BY a.activity ORDER BY count DESC`, [request.user!.role, request.user!.id, deviceId]);
  response.json({ statistics: result.rows });
});

app.get("/api/v1/statistics/alerts", requireAuth, async (request, response) => {
  const parsedDevice = request.query.device_id === undefined ? null : deviceIdSchema.safeParse(request.query.device_id);
  if (parsedDevice && !parsedDevice.success) return response.status(400).json({ error: "Invalid device_id" });
  const deviceId = parsedDevice?.success ? parsedDevice.data : null;
  const result = await pool.query(`SELECT date_trunc('day',a.occurred_at)::date AS date,a.type,COUNT(*)::int AS count
    FROM alerts a JOIN devices d ON d.device_id=a.device_id WHERE a.source <> 'SIMULATION' AND a.occurred_at >= CURRENT_DATE-INTERVAL '6 days'
      AND ($1='ADMIN' OR d.user_id=$2) AND ($3::text IS NULL OR d.device_id=$3)
    GROUP BY date_trunc('day',a.occurred_at)::date,a.type ORDER BY date`, [request.user!.role, request.user!.id, deviceId]);
  response.json({ statistics: result.rows });
});

app.post("/api/v1/telemetry", requireDeviceKey, async (request, response) => {
  const parsed = telemetrySchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid telemetry payload", details: parsed.error.flatten() });
  if (!mqttSourceMatchesDevice(parsed.data.device_id, parsed.data.source)) {
    return response.status(400).json({ error: "source does not match the device namespace (demo-* is SIMULATION; all other devices are DEVICE)" });
  }
  const telemetry = sanitizeSimulationTelemetry(parsed.data);
  const result = await saveTelemetry(telemetry);
  if (result.duplicate) return response.status(200).json({ accepted: true, ...result });
  publishRealtime("telemetry", { ...telemetry, id: result.id, event_created: result.event_created });
  if (result.event_created) publishRealtime("alert", { device_id: telemetry.device_id, type: "FALL", source: telemetry.source, status: "UNRESOLVED", occurred_at: telemetry.recorded_at ?? new Date() });
  response.status(201).json({ accepted: true, ...result });
});

app.post("/api/v1/events/sos", requireAuth, async (request, response) => {
  const parsed = sosSchema.safeParse(request.body);
  if (!parsed.success) return response.status(400).json({ error: "Invalid SOS payload", details: parsed.error.flatten() });
  if (!parsed.data.event_id) return response.status(400).json({ error: "event_id is required for safe SOS retries" });
  const result = await triggerCaregiverSos(parsed.data, request.user!, {
    canAccessDevice: async (deviceId, userId) => {
      const owned = await pool.query("SELECT 1 FROM devices WHERE device_id=$1 AND user_id=$2", [deviceId, userId]);
      return Boolean(owned.rowCount);
    },
    save: (input) => saveSos(input, "CAREGIVER"),
  });
  if (result.status === 404) return response.status(404).json({ error: "Device not found" });
  if (result.shouldBroadcast) publishRealtime("alert", result.realtimeAlert);
  response.status(result.status).json({ accepted: true, ...result.saved });
});

app.patch("/api/v1/events/:id/ack", requireAuth, async (request, response) => {
  const id = z.string().regex(/^[1-9][0-9]*$/).safeParse(request.params.id);
  if (!id.success) return response.status(400).json({ error: "Invalid event ID" });
  const alert = await resolveAlert(id.data, request.user!);
  if (!alert) return response.status(404).json({ error: "Unresolved alert not found" });
  if (alert) publishRealtime("alert:resolved", alert);
  response.json({ acknowledged: Boolean(alert), alert });
});

const dashboardDist = resolve(dirname(fileURLToPath(import.meta.url)), "../../dashboard/dist");
if (configNodeEnv() === "production" && existsSync(dashboardDist)) {
  app.use(express.static(dashboardDist, { index: "index.html", maxAge: "1h" }));
}

app.use((_request, response) => response.status(404).json({ error: "API endpoint not found" }));

const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
  console.error("API error:", error);
  response.status(500).json({ error: "Server error. Please try again." });
};
app.use(errorHandler);

function parseLimit(value: unknown, fallback: number, maximum: number) {
  const parsed = Number(value ?? fallback);
  return Number.isInteger(parsed) && parsed >= 1 ? Math.min(parsed, maximum) : fallback;
}

function configNodeEnv() {
  return process.env.NODE_ENV ?? "development";
}
