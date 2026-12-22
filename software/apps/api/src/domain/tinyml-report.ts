import { readFile, stat } from "node:fs/promises";
import { z } from "zod";
import { config } from "../config.js";

const rate = z.number().min(0).max(1);
const metricsSchema = z.object({
  accuracy: rate,
  macro_f1: rate,
  fall: z.object({
    precision: rate,
    recall: rate,
    f1: rate,
    support: z.number().int().nonnegative(),
    false_negative_rate: rate.nullable().optional(),
  }).passthrough(),
  normal: z.object({ false_positive_rate: rate.nullable().optional() }).passthrough(),
  confusion_counts: z.object({
    true_negative: z.number().int().nonnegative(),
    false_positive: z.number().int().nonnegative(),
    false_negative: z.number().int().nonnegative(),
    true_positive: z.number().int().nonnegative(),
  }).passthrough(),
}).passthrough();

const exportSchema = z.object({
  float32: z.object({ size_bytes: z.number().int().nonnegative(), test_metrics: metricsSchema }).passthrough(),
  int8: z.object({
    conversion: z.enum(["success", "failed"]),
    size_bytes: z.number().int().nonnegative().optional(),
    test_metrics: metricsSchema.optional(),
  }).passthrough(),
  quantization_comparison: z.object({
    size_reduction_percent: z.number().nullable().optional(),
    accuracy_delta_percentage_points: z.number().nullable().optional(),
    fall_f1_delta_percentage_points: z.number().nullable().optional(),
  }).passthrough().optional(),
  threshold_evaluation: z.object({
    validation_selected_threshold: rate.optional(),
    test_metrics_float32_at_selected_threshold: metricsSchema.optional(),
    firmware_default_threshold: rate.optional(),
    test_metrics_float32_at_firmware_default: metricsSchema.optional(),
    test_metrics_int8_at_selected_threshold: metricsSchema.optional(),
    test_metrics_int8_at_firmware_default: metricsSchema.optional(),
  }).passthrough().optional(),
}).passthrough();

const trainingReportSchema = z.object({
  dataset_metadata: z.object({
    dataset_name: z.string().optional(),
    group_by: z.string().nullable().optional(),
    training_sampling_rate_hz: z.number().positive(),
    window_size_samples: z.number().int().positive().optional(),
    window_duration_seconds: z.number().positive().optional(),
    window_counts: z.record(z.string(), z.record(z.string(), z.number().int().nonnegative())).optional(),
    placement_counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
    sensor_model_counts: z.record(z.string(), z.number().int().nonnegative()).optional(),
  }).passthrough(),
  model_selection: z.object({ winner: z.string().min(1), metric: z.string().min(1) }).passthrough(),
  test_metrics: z.record(z.string(), metricsSchema),
  tflite_exports: z.record(z.string(), exportSchema),
  deployment_compatibility: z.object({
    ready: z.boolean(),
    target_sampling_rate_hz: z.number().positive(),
    observed_sampling_rate_hz: z.number().positive().nullable().optional(),
    reason: z.string().optional(),
  }).passthrough(),
}).passthrough();

function translateDeploymentReason(reason: string): string {
  if (/Vị trí đeo và model cảm biến của toàn bộ dữ liệu khớp thiết bị mục tiêu\./i.test(reason)) {
    return "The recorded wearing location and sensor model match this firmware deployment configuration.";
  }

  const samplingRateMismatch = reason.match(/Dữ liệu được huấn luyện ở ([\d.]+) Hz nhưng firmware cần ([\d.]+) Hz; không xuất model firmware\./i);
  if (samplingRateMismatch) {
    return `Training data was collected at ${samplingRateMismatch[1]} Hz, but the firmware requires ${samplingRateMismatch[2]} Hz. Firmware model export is blocked.`;
  }

  const sensorMismatch = reason.match(/Dữ liệu cảm biến (.+?) không khớp firmware MPU6050; không xuất model firmware\./i);
  if (sensorMismatch) {
    return `The ${sensorMismatch[1]} sensor data does not match the MPU6050 firmware target. Firmware model export is blocked.`;
  }

  if (/[\u00C0-\u024F]/.test(reason)) {
    return "The model is not compatible with the current firmware. Review the training report for the deployment mismatch.";
  }
  return reason;
}

export type TinyMlTrainingReportResponse =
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
      float32: { size_bytes: number; metrics: z.infer<typeof metricsSchema> };
      int8: { conversion: "success" | "failed"; size_bytes: number | null; metrics: z.infer<typeof metricsSchema> | null };
      quantization: {
        size_reduction_percent: number | null;
        accuracy_delta_percentage_points: number | null;
        fall_f1_delta_percentage_points: number | null;
      };
    };
    threshold: {
      validation_selected: number | null;
      validation_selected_test_metrics: z.infer<typeof metricsSchema> | null;
      firmware_default: number | null;
      firmware_default_test_metrics: z.infer<typeof metricsSchema> | null;
    };
    deployment: { ready: boolean; observed_sampling_rate_hz: number | null; target_sampling_rate_hz: number; reason: string };
  };

export async function loadTinyMlTrainingReport(): Promise<TinyMlTrainingReportResponse> {
  let fileContents: string;
  let updatedAt: string;
  try {
    [fileContents, updatedAt] = await Promise.all([
      readFile(config.tinymlReportPath, "utf8"),
      stat(config.tinymlReportPath).then((file) => file.mtime.toISOString()),
    ]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { available: false, reason: "TinyML report not found. Run the training pipeline first." };
    }
    throw error;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(fileContents);
  } catch {
    return { available: false, reason: "The TinyML report is not valid JSON." };
  }
  const parsed = trainingReportSchema.safeParse(raw);
  if (!parsed.success) return { available: false, reason: "The TinyML report is missing fields or contains invalid metrics." };

  const report = parsed.data;
  const winner = report.model_selection.winner;
  const modelExport = report.tflite_exports[winner];
  const testMetrics = report.test_metrics[winner];
  if (!modelExport || !testMetrics) {
    return { available: false, reason: "The selected model has no test metrics in the report." };
  }
  const threshold = modelExport.threshold_evaluation;
  const placements = report.dataset_metadata.placement_counts ?? {};
  const sensorModels = report.dataset_metadata.sensor_model_counts ?? {};
  const selectedTestMetrics = threshold?.test_metrics_float32_at_selected_threshold ?? null;
  return {
    available: true,
    updated_at: updatedAt,
    dataset: {
      name: report.dataset_metadata.dataset_name ?? "IMU dataset",
      group_by: report.dataset_metadata.group_by ?? null,
      sampling_rate_hz: report.dataset_metadata.training_sampling_rate_hz,
      target_sampling_rate_hz: report.deployment_compatibility.target_sampling_rate_hz,
      window_size_samples: report.dataset_metadata.window_size_samples ?? null,
      window_duration_seconds: report.dataset_metadata.window_duration_seconds ?? null,
      window_counts: report.dataset_metadata.window_counts ?? {},
      placement: Object.keys(placements).join(", ") || "Not specified",
      sensor_model: Object.keys(sensorModels).join(", ") || "Not specified",
      test_window_count: testMetrics.fall.support + testMetrics.confusion_counts.true_negative +
        testMetrics.confusion_counts.false_positive,
    },
    model: {
      name: winner,
      selection_metric: report.model_selection.metric,
      float32: { size_bytes: modelExport.float32.size_bytes, metrics: modelExport.float32.test_metrics },
      int8: {
        conversion: modelExport.int8.conversion,
        size_bytes: modelExport.int8.size_bytes ?? null,
        metrics: modelExport.int8.test_metrics ?? null,
      },
      quantization: {
        size_reduction_percent: modelExport.quantization_comparison?.size_reduction_percent ?? null,
        accuracy_delta_percentage_points: modelExport.quantization_comparison?.accuracy_delta_percentage_points ?? null,
        fall_f1_delta_percentage_points: modelExport.quantization_comparison?.fall_f1_delta_percentage_points ?? null,
      },
    },
    threshold: {
      validation_selected: threshold?.validation_selected_threshold ?? null,
      validation_selected_test_metrics: selectedTestMetrics,
      firmware_default: threshold?.firmware_default_threshold ?? null,
      firmware_default_test_metrics: threshold?.test_metrics_float32_at_firmware_default ?? null,
    },
    deployment: {
      ready: report.deployment_compatibility.ready,
      observed_sampling_rate_hz: report.deployment_compatibility.observed_sampling_rate_hz ?? report.dataset_metadata.training_sampling_rate_hz,
      target_sampling_rate_hz: report.deployment_compatibility.target_sampling_rate_hz,
      reason: translateDeploymentReason(report.deployment_compatibility.reason ?? "Model compatibility with the firmware must be verified."),
    },
  };
}
