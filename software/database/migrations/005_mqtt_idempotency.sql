ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS message_id VARCHAR(128);
CREATE UNIQUE INDEX IF NOT EXISTS idx_telemetry_device_message
  ON telemetry(device_id, message_id) WHERE message_id IS NOT NULL;

ALTER TABLE alerts ADD COLUMN IF NOT EXISTS source_event_id VARCHAR(128);
CREATE UNIQUE INDEX IF NOT EXISTS idx_alerts_device_source_event
  ON alerts(device_id, source_event_id) WHERE source_event_id IS NOT NULL;
