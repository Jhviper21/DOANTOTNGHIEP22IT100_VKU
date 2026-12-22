CREATE TABLE IF NOT EXISTS devices (
  device_id VARCHAR(64) PRIMARY KEY,
  display_name VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS telemetry (
  id BIGSERIAL PRIMARY KEY,
  device_id VARCHAR(64) NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  recorded_at TIMESTAMPTZ NOT NULL,
  activity VARCHAR(16) NOT NULL DEFAULT 'UNKNOWN'
    CHECK (activity IN ('STANDING', 'WALKING', 'SITTING', 'LYING', 'FALL', 'UNKNOWN')),
  fall_detected BOOLEAN NOT NULL DEFAULT FALSE,
  heart_rate REAL CHECK (heart_rate IS NULL OR heart_rate BETWEEN 0 AND 250),
  spo2 REAL CHECK (spo2 IS NULL OR spo2 BETWEEN 0 AND 100),
  battery_percent REAL CHECK (battery_percent IS NULL OR battery_percent BETWEEN 0 AND 100),
  rssi SMALLINT CHECK (rssi IS NULL OR rssi BETWEEN -150 AND 0),
  raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_recorded
  ON telemetry (device_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  device_id VARCHAR(64) NOT NULL REFERENCES devices(device_id) ON DELETE CASCADE,
  event_type VARCHAR(16) NOT NULL CHECK (event_type IN ('FALL', 'SOS')),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  details VARCHAR(240) NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  acknowledged_by VARCHAR(120),
  source VARCHAR(16) NOT NULL DEFAULT 'DEVICE' CHECK (source IN ('DEVICE', 'CAREGIVER'))
);

CREATE INDEX IF NOT EXISTS idx_events_time ON events (occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_events_unacknowledged
  ON events (occurred_at DESC) WHERE acknowledged_at IS NULL;
