export type Activity = "STANDING" | "WALKING" | "SITTING" | "LYING" | "FALL" | "UNKNOWN";
export type UserRole = "ADMIN" | "CAREGIVER";
export type DeviceStatus = "ONLINE" | "OFFLINE";
export type AlertStatus = "UNRESOLVED" | "RESOLVED";
export type DataSource = "DEVICE" | "SIMULATION";

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  active: boolean;
  created_at?: string;
}

export interface Device {
  device_id: string;
  display_name: string | null;
  last_seen: string | null;
  online: boolean;
  activity: Activity | null;
  fall_detected: boolean | null;
  heart_rate: number | null;
  spo2: number | null;
  battery_percent: number | null;
  rssi: number | null;
  status?: DeviceStatus;
  firmware_version?: string | null;
  user_id?: string | null;
  source?: DataSource;
}

export interface Telemetry {
  id: string;
  device_id: string;
  recorded_at: string;
  activity: Activity;
  fall_detected: boolean;
  heart_rate: number | null;
  spo2: number | null;
  battery_percent: number | null;
  rssi: number | null;
  confidence?: number | null;
  ax?: number | null;
  ay?: number | null;
  az?: number | null;
  gx?: number | null;
  gy?: number | null;
  gz?: number | null;
  source: DataSource;
  prediction?: "NORMAL" | "FALL" | null;
  model_version?: string | null;
  signal_quality?: "GOOD" | "DEGRADED" | "INVALID" | null;
  inference_ms?: number | null;
}

export interface ImuSample {
  sample_id: string;
  device_id: string;
  source: DataSource;
  device_millis: number;
  sample_rate_hz: number;
  recorded_at: string;
  ax: number;
  ay: number;
  az: number;
  gx: number;
  gy: number;
  gz: number;
}

export interface TelemetryCursor {
  recorded_at: string;
  id: string;
}

export interface FallEvent {
  id: string;
  device_id: string;
  event_type: "FALL" | "SOS";
  occurred_at: string;
  details: string;
  acknowledged_at: string | null;
  acknowledged_by: string | null;
  source: "DEVICE" | "CAREGIVER" | "SIMULATION";
}

export interface ActivityRecord {
  id: string;
  device_id: string;
  activity: Activity;
  confidence: number | null;
  started_at: string;
  ended_at: string | null;
  source: string;
}

export interface Alert {
  id: string;
  device_id: string;
  type: "FALL" | "SOS";
  confidence: number | null;
  status: AlertStatus;
  occurred_at: string;
  resolved_at: string | null;
  resolved_by_name: string | null;
  source: "DEVICE" | "CAREGIVER" | "SIMULATION";
  message: string | null;
}

export interface StatisticsOverview {
  devices_total: string;
  devices_online: string;
  activities_today: string;
  falls_today: string;
  sos_today: string;
  unresolved_alerts: string;
}

export interface ActivityCount {
  activity: Activity;
  count: number;
}

export interface DailyAlertCount {
  date: string;
  type: "FALL" | "SOS";
  count: number;
}

export interface HealthStatus {
  status: "ok" | "degraded" | "unavailable";
  database: "connected" | "disconnected";
  mqtt: { configured: boolean; connected: boolean };
}

export interface TinyMlMetricSummary {
  accuracy: number;
  macro_f1: number;
  fall: {
    precision: number;
    recall: number;
    f1: number;
    support: number;
    false_negative_rate?: number | null;
  };
  normal: { false_positive_rate?: number | null };
  confusion_counts: {
    true_negative: number;
    false_positive: number;
    false_negative: number;
    true_positive: number;
  };
}

export type TinyMlTrainingReport =
  | { available: false; reason: string }
  | {
    available: true;
    updated_at: string;
    dataset: {
      name: string;
      group_by: string | null;
      sampling_rate_hz: number;
      target_sampling_rate_hz: number;
      window_size_samples: number | null;
      window_duration_seconds: number | null;
      window_counts: Record<string, Record<string, number>>;
      placement: string;
      sensor_model: string;
      test_window_count: number;
    };
    model: {
      name: string;
      selection_metric: string;
      float32: { size_bytes: number; metrics: TinyMlMetricSummary };
      int8: { conversion: "success" | "failed"; size_bytes: number | null; metrics: TinyMlMetricSummary | null };
      quantization: {
        size_reduction_percent: number | null;
        accuracy_delta_percentage_points: number | null;
        fall_f1_delta_percentage_points: number | null;
      };
    };
    threshold: {
      validation_selected: number | null;
      validation_selected_test_metrics: TinyMlMetricSummary | null;
      firmware_default: number | null;
      firmware_default_test_metrics: TinyMlMetricSummary | null;
    };
    deployment: { ready: boolean; observed_sampling_rate_hz: number | null; target_sampling_rate_hz: number; reason: string };
  };
