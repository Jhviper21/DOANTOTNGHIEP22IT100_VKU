import type { SosInput, TelemetryInput } from "../domain/telemetry.js";
import { sanitizeSimulationAlert, sanitizeSimulationTelemetry } from "../domain/telemetry.js";
import type { SessionUser } from "../domain/auth.js";
import { mqttSourceForDevice } from "../domain/mqtt-source.js";
import { pool } from "./pool.js";

export async function saveTelemetry(input: TelemetryInput) {
  input = sanitizeSimulationTelemetry(input);
  const client = await pool.connect();
  const recordedAt = input.recorded_at ?? new Date();
  // A class prediction is a rolling state; only the device's latched event pulse opens an alert.
  const fallDetected = input.fall_detected;
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [input.device_id]);
    await client.query(
      `INSERT INTO devices(device_id, last_seen, status, firmware_version, source) VALUES ($1, $2, 'ONLINE', $3, $4)
       ON CONFLICT (device_id) DO UPDATE SET
         last_seen = GREATEST(devices.last_seen, EXCLUDED.last_seen), status = 'ONLINE',
         firmware_version = COALESCE(EXCLUDED.firmware_version, devices.firmware_version),
         source = EXCLUDED.source`,
      [input.device_id, recordedAt, input.firmware_version ?? null, input.source],
    );
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO telemetry
        (device_id, recorded_at, activity, fall_detected, heart_rate, spo2, battery_percent, rssi,
         confidence, ax, ay, az, gx, gy, gz, source, prediction, model_version, signal_quality, message_id, inference_ms, raw_payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22::jsonb)
       ON CONFLICT (device_id,message_id) WHERE message_id IS NOT NULL DO NOTHING RETURNING id`,
      [input.device_id, recordedAt, input.activity, fallDetected, input.heart_rate ?? null,
        input.spo2 ?? null, input.battery_percent ?? null, input.rssi ?? null, input.confidence ?? null,
        input.ax ?? null, input.ay ?? null, input.az ?? null, input.gx ?? null, input.gy ?? null,
        input.gz ?? null, input.source, input.prediction ?? null, input.model_version ?? null,
        input.signal_quality ?? null, input.message_id ?? null, input.inference_ms ?? null, JSON.stringify(input)],
    );
    if (!inserted.rows[0] && input.message_id) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM telemetry WHERE device_id=$1 AND message_id=$2",
        [input.device_id, input.message_id],
      );
      await client.query("COMMIT");
      return { id: existing.rows[0]?.id, event_created: false, duplicate: true };
    }

    const latestActivity = await client.query<{ activity: string }>(
      `SELECT activity FROM activities WHERE device_id=$1 ORDER BY started_at DESC,id DESC LIMIT 1`,
      [input.device_id],
    );
    if (latestActivity.rows[0]?.activity !== input.activity) {
      await client.query(
        `UPDATE activities SET ended_at=$2 WHERE device_id=$1 AND ended_at IS NULL`,
        [input.device_id, recordedAt],
      );
      await client.query(
        `INSERT INTO activities(device_id,activity,confidence,started_at,source) VALUES ($1,$2,$3,$4,$5)`,
        [input.device_id, input.activity, input.confidence ?? null, recordedAt,
          input.source === "SIMULATION" ? "SIMULATION" : input.model_version ? "TINYML" : "DEVICE"],
      );
    }

    let eventCreated = false;
    if (fallDetected) {
      const recent = await client.query(
        `SELECT 1 FROM events WHERE device_id = $1 AND event_type = 'FALL'
         AND occurred_at BETWEEN $2::timestamptz - INTERVAL '30 seconds'
                             AND $2::timestamptz + INTERVAL '30 seconds' LIMIT 1`,
        [input.device_id, recordedAt],
      );
      if (recent.rowCount === 0) {
        const alert = await client.query<{ id: string }>(
          `INSERT INTO alerts(device_id,type,confidence,status,occurred_at,source,message)
         VALUES ($1,'FALL',$2,'UNRESOLVED',$3,$4,$5) RETURNING id`,
          [input.device_id, input.confidence ?? null, recordedAt, input.source, input.source === "SIMULATION" ? 'Simulated fall event' : 'Fall detected by TinyML device'],
        );
        await client.query(
          `INSERT INTO events(device_id, event_type, occurred_at, details, source)
           VALUES ($1, 'FALL', $2, $3, $4)`,
          [input.device_id, recordedAt, input.source === "SIMULATION" ? 'Simulated fall event' : 'Fall detected by TinyML device', input.source],
        );
        await client.query(
          `INSERT INTO system_events(device_id,event_type,message,created_at) VALUES ($1,'FALL_ALERT',$2,$3)`,
          [input.device_id, `Alert ${alert.rows[0]?.id ?? ""} generated`, recordedAt],
        );
        eventCreated = true;
      }
    }

    await client.query("COMMIT");
    return { id: inserted.rows[0]?.id, event_created: eventCreated, duplicate: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function saveSos(input: SosInput, source: "DEVICE" | "CAREGIVER" | "SIMULATION" = "DEVICE") {
  return saveAlert({ device_id: input.device_id, type: "SOS", message: input.message, recorded_at: input.recorded_at, event_id: input.event_id }, source);
}

export async function saveAlert(input: { device_id: string; type: "FALL" | "SOS"; confidence?: number | null; message: string; recorded_at?: Date; event_id?: string }, source: "DEVICE" | "CAREGIVER" | "SIMULATION" = "DEVICE") {
  input = sanitizeSimulationAlert(input, source);
  const occurredAt = input.recorded_at ?? new Date();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [input.device_id]);
    const deviceSource = mqttSourceForDevice(input.device_id);
    await client.query(
      `INSERT INTO devices(device_id,last_seen,status,source) VALUES ($1,$2,'ONLINE',$3)
       ON CONFLICT(device_id) DO UPDATE SET last_seen=GREATEST(devices.last_seen,EXCLUDED.last_seen),status='ONLINE',source=EXCLUDED.source`,
      [input.device_id, occurredAt, deviceSource],
    );
    const alert = await client.query<{ id: string }>(
      `INSERT INTO alerts(device_id,type,confidence,status,occurred_at,source,message,source_event_id)
       VALUES ($1,$2,$3,'UNRESOLVED',$4,$5,$6,$7)
       ON CONFLICT (device_id,source_event_id) WHERE source_event_id IS NOT NULL DO NOTHING RETURNING id`,
      [input.device_id, input.type, input.confidence ?? null, occurredAt, source, input.message, input.event_id ?? null],
    );
    if (!alert.rows[0] && input.event_id) {
      const existing = await client.query<{ id: string }>(
        "SELECT id FROM alerts WHERE device_id=$1 AND source_event_id=$2",
        [input.device_id, input.event_id],
      );
      await client.query("COMMIT");
      return { id: String(existing.rows[0]?.id ?? ""), duplicate: true };
    }
    await client.query(
      `INSERT INTO events(device_id,event_type,occurred_at,details,source) VALUES ($1,$2,$3,$4,$5)`,
      [input.device_id, input.type, occurredAt, input.message, source],
    );
    await client.query(
      `INSERT INTO system_events(device_id,event_type,message,created_at) VALUES ($1,$2,$3,$4)`,
      [input.device_id, `${input.type}_ALERT`, `Alert ${alert.rows[0]?.id ?? ""} generated`, occurredAt],
    );
    await client.query("COMMIT");
    return { id: String(alert.rows[0]?.id ?? ""), duplicate: false };
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function resolveAlert(id: string, user: SessionUser) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      `UPDATE alerts SET status='RESOLVED', resolved_at=NOW(), resolved_by=$2
       WHERE id=$1 AND status='UNRESOLVED'
         AND EXISTS (SELECT 1 FROM devices d WHERE d.device_id=alerts.device_id AND ($3='ADMIN' OR d.user_id=$2))
       RETURNING id,device_id,type,status,resolved_at,occurred_at`,
      [id, user.id, user.role],
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(`UPDATE events SET acknowledged_at=NOW(), acknowledged_by=$3
      WHERE device_id=$1 AND event_type=$2 AND occurred_at=$4 AND acknowledged_at IS NULL`,
      [result.rows[0].device_id, result.rows[0].type, user.name, result.rows[0].occurred_at]);
    await client.query(`INSERT INTO system_events(device_id,event_type,message) VALUES ($1,'ALERT_RESOLVED',$2)`,
      [result.rows[0].device_id, `Alert ${id} resolved by ${user.name}`]);
    await client.query("COMMIT");
    return result.rows[0];
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function setDeviceStatus(deviceId: string, status: "ONLINE" | "OFFLINE", recordedAt: Date, firmwareVersion?: string) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const previous = await client.query<{ status: string }>("SELECT status FROM devices WHERE device_id=$1 FOR UPDATE", [deviceId]);
    const statusChanged = previous.rows[0]?.status !== status;
    const source = mqttSourceForDevice(deviceId);
    await client.query(
      `INSERT INTO devices(device_id,last_seen,status,firmware_version,source) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT(device_id) DO UPDATE SET status=$3,
         last_seen=CASE WHEN $3='ONLINE' THEN GREATEST(devices.last_seen,$2) ELSE devices.last_seen END,
         firmware_version=COALESCE($4,devices.firmware_version),source=$5`,
      [deviceId, recordedAt, status, firmwareVersion ?? null, source],
    );
    if (statusChanged) {
      await client.query(`INSERT INTO system_events(device_id,event_type,message,created_at) VALUES ($1,$2,$3,$4)`,
        [deviceId, status, `Device ${deviceId} is ${status.toLowerCase()}`, recordedAt]);
    }
    await client.query("COMMIT");
    return statusChanged;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}
