ALTER TABLE devices ADD COLUMN IF NOT EXISTS source VARCHAR(16) NOT NULL DEFAULT 'DEVICE';
ALTER TABLE devices DROP CONSTRAINT IF EXISTS devices_source_check;
ALTER TABLE devices ADD CONSTRAINT devices_source_check CHECK (source IN ('DEVICE', 'SIMULATION'));
UPDATE devices SET source='SIMULATION' WHERE device_id LIKE 'demo-%';

ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS source VARCHAR(16) NOT NULL DEFAULT 'DEVICE';
ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS prediction VARCHAR(16);
ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS model_version VARCHAR(64);
ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS signal_quality VARCHAR(16);
ALTER TABLE telemetry DROP CONSTRAINT IF EXISTS telemetry_source_check;
ALTER TABLE telemetry ADD CONSTRAINT telemetry_source_check CHECK (source IN ('DEVICE', 'SIMULATION'));
ALTER TABLE telemetry ADD CONSTRAINT telemetry_prediction_check
  CHECK (prediction IS NULL OR prediction IN ('NORMAL', 'FALL'));
ALTER TABLE telemetry ADD CONSTRAINT telemetry_signal_quality_check
  CHECK (signal_quality IS NULL OR signal_quality IN ('GOOD', 'DEGRADED', 'INVALID'));

UPDATE telemetry SET source='SIMULATION'
WHERE device_id LIKE 'demo-%' OR raw_payload->>'source'='SIMULATION';
UPDATE telemetry SET prediction=raw_payload->>'prediction',
  model_version=raw_payload->>'model_version',
  signal_quality=raw_payload->>'signal_quality';
UPDATE activities SET source='SIMULATION' WHERE device_id LIKE 'demo-%';
UPDATE alerts SET source='SIMULATION' WHERE device_id LIKE 'demo-%';
UPDATE events SET source='SIMULATION' WHERE device_id LIKE 'demo-%';
