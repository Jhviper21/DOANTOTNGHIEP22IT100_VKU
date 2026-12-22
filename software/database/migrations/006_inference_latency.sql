ALTER TABLE telemetry ADD COLUMN IF NOT EXISTS inference_ms SMALLINT
  CHECK (inference_ms IS NULL OR inference_ms BETWEEN 0 AND 10000);
