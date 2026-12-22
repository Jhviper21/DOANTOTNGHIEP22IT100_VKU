from __future__ import annotations

import json
import logging
import os
import sqlite3
from contextlib import asynccontextmanager, contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Query
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field
import paho.mqtt.client as mqtt


ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = ROOT / "web"
DB_PATH = Path(os.getenv("FALLWATCH_DB", ROOT / "fallwatch.db"))
LOGGER = logging.getLogger("fallwatch.mqtt")
def connect_db() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


@contextmanager
def db_session():
    conn = connect_db()
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with db_session() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS telemetry (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id TEXT NOT NULL,
                recorded_at TEXT NOT NULL,
                activity TEXT NOT NULL,
                fall_detected INTEGER NOT NULL DEFAULT 0,
                heart_rate REAL,
                spo2 REAL,
                battery_percent REAL,
                rssi INTEGER,
                raw_json TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
                ON telemetry(device_id, recorded_at DESC);
            CREATE TABLE IF NOT EXISTS events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                device_id TEXT NOT NULL,
                event_type TEXT NOT NULL,
                created_at TEXT NOT NULL,
                details TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_events_time ON events(created_at DESC);
            """
        )


@asynccontextmanager
async def lifespan(_: FastAPI):
    global mqtt_client
    init_db()
    mqtt_host = os.getenv("MQTT_HOST")
    if mqtt_host:
        mqtt_client = mqtt.Client(
            callback_api_version=mqtt.CallbackAPIVersion.VERSION2,
            client_id=os.getenv("MQTT_CLIENT_ID", "fallwatch-backend"),
        )
        mqtt_user = os.getenv("MQTT_USERNAME")
        mqtt_password = os.getenv("MQTT_PASSWORD")
        if mqtt_user:
            mqtt_client.username_pw_set(mqtt_user, mqtt_password)
        mqtt_client.on_connect = on_mqtt_connect
        mqtt_client.on_message = on_mqtt_message
        mqtt_client.connect_async(
            mqtt_host,
            int(os.getenv("MQTT_PORT", "1883")),
            keepalive=30,
        )
        mqtt_client.loop_start()
        LOGGER.info("MQTT subscriber started for broker %s", mqtt_host)
    else:
        LOGGER.info("MQTT disabled; set MQTT_HOST to enable the subscriber")
    try:
        yield
    finally:
        if mqtt_client is not None:
            mqtt_client.loop_stop()
            mqtt_client.disconnect()
            mqtt_client = None


app = FastAPI(title="FallWatch API", version="0.1.0", lifespan=lifespan)
mqtt_client: mqtt.Client | None = None


class TelemetryIn(BaseModel):
    device_id: str = Field(min_length=1, max_length=64)
    recorded_at: datetime | None = None
    activity: Literal["STANDING", "WALKING", "SITTING", "LYING", "FALL", "UNKNOWN"] = "UNKNOWN"
    fall_detected: bool = False
    heart_rate: float | None = Field(default=None, ge=0, le=250)
    spo2: float | None = Field(default=None, ge=0, le=100)
    battery_percent: float | None = Field(default=None, ge=0, le=100)
    rssi: int | None = Field(default=None, ge=-150, le=0)


class SosIn(BaseModel):
    device_id: str = Field(min_length=1, max_length=64)
    message: str = Field(default="SOS button pressed", max_length=240)
    recorded_at: datetime | None = None


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def normalized_time(value: datetime | None) -> str:
    stamp = value or utc_now()
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=timezone.utc)
    return stamp.astimezone(timezone.utc).isoformat()


def row_dict(row: sqlite3.Row | None) -> dict | None:
    return dict(row) if row is not None else None


def on_mqtt_connect(client, _userdata, _flags, reason_code, _properties):
    if reason_code.is_failure:
        LOGGER.error("MQTT connection failed: %s", reason_code)
        return
    prefix = os.getenv("MQTT_TOPIC_PREFIX", "fallwatch").strip("/")
    client.subscribe(f"{prefix}/+/telemetry", qos=1)
    client.subscribe(f"{prefix}/+/sos", qos=1)
    LOGGER.info("Subscribed to %s/+/telemetry and %s/+/sos", prefix, prefix)


def on_mqtt_message(_client, _userdata, message):
    prefix = os.getenv("MQTT_TOPIC_PREFIX", "fallwatch").strip("/")
    parts = message.topic.split("/")
    prefix_parts = prefix.split("/") if prefix else []
    if parts[:len(prefix_parts)] != prefix_parts:
        return
    tail = parts[len(prefix_parts):]
    if len(tail) != 2 or tail[1] not in {"telemetry", "sos"}:
        return
    try:
        payload = json.loads(message.payload.decode("utf-8"))
        if not isinstance(payload, dict):
            raise ValueError("MQTT payload must be a JSON object")
        payload["device_id"] = tail[0]
        if tail[1] == "telemetry":
            ingest_telemetry(TelemetryIn.model_validate(payload))
        else:
            create_sos(SosIn.model_validate(payload))
    except (UnicodeDecodeError, json.JSONDecodeError, ValueError) as exc:
        LOGGER.warning("Ignored invalid MQTT message on %s: %s", message.topic, exc)


@app.get("/api/v1/health")
def health():
    return {
        "status": "ok",
        "service": "fallwatch-api",
        "time": normalized_time(None),
        "mqtt": {"enabled": mqtt_client is not None, "connected": bool(mqtt_client and mqtt_client.is_connected())},
    }


@app.post("/api/v1/telemetry", status_code=201)
def ingest_telemetry(payload: TelemetryIn):
    recorded_at = normalized_time(payload.recorded_at)
    data = payload.model_dump(mode="json")
    event_type = "FALL" if payload.fall_detected or payload.activity == "FALL" else None
    with db_session() as conn:
        event_created = False
        cur = conn.execute(
            """INSERT INTO telemetry
               (device_id, recorded_at, activity, fall_detected, heart_rate, spo2,
                battery_percent, rssi, raw_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (payload.device_id, recorded_at, payload.activity,
             int(payload.fall_detected or payload.activity == "FALL"),
             payload.heart_rate, payload.spo2, payload.battery_percent,
             payload.rssi, json.dumps(data)),
        )
        if event_type:
            recent_event = conn.execute(
                """SELECT id FROM events WHERE device_id = ? AND event_type = ?
                   AND created_at >= ? ORDER BY created_at DESC LIMIT 1""",
                (payload.device_id, event_type,
                 (datetime.fromisoformat(recorded_at) - timedelta(seconds=30)).isoformat()),
            ).fetchone()
            if recent_event is None:
                conn.execute(
                    "INSERT INTO events(device_id, event_type, created_at, details) VALUES (?, ?, ?, ?)",
                    (payload.device_id, event_type, recorded_at, "Fall detected by device"),
                )
                event_created = True
        item_id = cur.lastrowid
    return {"accepted": True, "id": item_id, "event_created": event_created}


@app.post("/api/v1/events/sos", status_code=201)
def create_sos(payload: SosIn):
    created_at = normalized_time(payload.recorded_at)
    with db_session() as conn:
        cur = conn.execute(
            "INSERT INTO events(device_id, event_type, created_at, details) VALUES (?, 'SOS', ?, ?)",
            (payload.device_id, created_at, payload.message),
        )
        item_id = cur.lastrowid
    return {"accepted": True, "id": item_id}


@app.get("/api/v1/devices/latest")
def latest_device():
    with db_session() as conn:
        row = conn.execute(
            """SELECT device_id, recorded_at, activity, fall_detected, heart_rate,
                      spo2, battery_percent, rssi
               FROM telemetry ORDER BY recorded_at DESC LIMIT 1"""
        ).fetchone()
    result = row_dict(row)
    if result:
        timestamp = datetime.fromisoformat(result["recorded_at"])
        age = utc_now() - timestamp
        result["online"] = timedelta(0) <= age <= timedelta(seconds=30)
        result["fall_detected"] = bool(result["fall_detected"])
    return {"device": result}


@app.get("/api/v1/telemetry")
def list_telemetry(limit: int = Query(default=48, ge=1, le=500)):
    with db_session() as conn:
        rows = conn.execute(
            """SELECT device_id, recorded_at, activity, fall_detected, heart_rate,
                      spo2, battery_percent, rssi
               FROM telemetry ORDER BY recorded_at DESC, id DESC LIMIT ?""",
            (limit,),
        ).fetchall()
    return {"readings": [dict(row) for row in reversed(rows)]}


@app.get("/api/v1/events")
def list_events(limit: int = Query(default=50, ge=1, le=200)):
    with db_session() as conn:
        rows = conn.execute(
            "SELECT id, device_id, event_type, created_at, details FROM events ORDER BY created_at DESC, id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return {"events": [dict(row) for row in rows]}


@app.get("/")
def dashboard():
    return FileResponse(WEB_DIR / "index.html")


@app.get("/sw.js")
def service_worker():
    return FileResponse(WEB_DIR / "sw.js", media_type="application/javascript", headers={"Service-Worker-Allowed": "/"})


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
