#!/usr/bin/env python3
"""Train and compare a feature tree, MLP and 1D CNN on prepared real recordings."""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil

import numpy as np
import tensorflow as tf
from sklearn.metrics import accuracy_score, confusion_matrix, precision_recall_fscore_support
from sklearn.tree import DecisionTreeClassifier, export_text
from firmware_contract import (GENERATED_HEADER_MARKER, firmware_deployment_status,
                               invalidate_generated_firmware_export, validate_firmware_contract)


ROOT = Path(__file__).resolve().parents[1]
TFLM_RESOLVER_METHODS = {
    "CONV_2D": "AddConv2D", "EXPAND_DIMS": "AddExpandDims",
    "FULLY_CONNECTED": "AddFullyConnected", "MEAN": "AddMean",
    "MAX_POOL_2D": "AddMaxPool2D", "PACK": "AddPack", "PAD": "AddPad", "RELU": "AddRelu",
    "RESHAPE": "AddReshape", "SHAPE": "AddShape", "SOFTMAX": "AddSoftmax",
    "SQUEEZE": "AddSqueeze", "STRIDED_SLICE": "AddStridedSlice",
}


def score_predictions(y_true: np.ndarray, y_pred: np.ndarray, classes: list[str]) -> dict:
    precision, recall, f1, support = precision_recall_fscore_support(
        y_true, y_pred, labels=np.arange(len(classes)), zero_division=0
    )
    fall_index = classes.index("FALL")
    normal_index = classes.index("NORMAL")
    matrix = confusion_matrix(y_true, y_pred, labels=np.arange(len(classes)))
    tn = int(matrix[normal_index, normal_index])
    fp = int(matrix[normal_index, fall_index])
    fn = int(matrix[fall_index, normal_index])
    tp = int(matrix[fall_index, fall_index])
    return {
        "accuracy": float(accuracy_score(y_true, y_pred)),
        "macro_f1": float(np.mean(f1)),
        "per_class": {name: {"precision": float(precision[i]), "recall": float(recall[i]),
                             "f1": float(f1[i]), "support": int(support[i])}
                      for i, name in enumerate(classes)},
        "fall": {"precision": float(precision[fall_index]), "recall": float(recall[fall_index]),
                 "f1": float(f1[fall_index]), "support": int(support[fall_index]),
                 "false_negative_rate": fn / (fn + tp) if fn + tp else None},
        "normal": {"false_positive_rate": fp / (fp + tn) if fp + tn else None},
        "confusion_counts": {"true_negative": tn, "false_positive": fp,
                             "false_negative": fn, "true_positive": tp},
        "confusion_matrix": matrix.tolist(),
    }


def features(x: np.ndarray) -> np.ndarray:
    # Hand-crafted, bounded-size features for a small deployable decision tree.
    return np.concatenate((x.mean(axis=1), x.std(axis=1), x.min(axis=1), x.max(axis=1),
                           np.sqrt(np.mean(np.square(x), axis=1)),
                           np.mean(np.abs(np.diff(x, axis=1)), axis=1),
                           np.ptp(x, axis=1)), axis=1).astype(np.float32)


def build_mlp(input_shape: tuple[int, int], classes: int) -> tf.keras.Model:
    return tf.keras.Sequential([
        tf.keras.layers.Input(shape=input_shape), tf.keras.layers.Flatten(),
        tf.keras.layers.Dense(32, activation="relu"), tf.keras.layers.Dropout(0.2),
        tf.keras.layers.Dense(16, activation="relu"), tf.keras.layers.Dense(classes, activation="softmax"),
    ], name="fallwatch_mlp")


def build_cnn(input_shape: tuple[int, int], classes: int) -> tf.keras.Model:
    return tf.keras.Sequential([
        tf.keras.layers.Input(shape=input_shape),
        tf.keras.layers.Conv1D(16, 5, padding="same", activation="relu"),
        tf.keras.layers.MaxPooling1D(2), tf.keras.layers.Conv1D(24, 5, padding="same", activation="relu"),
        tf.keras.layers.GlobalAveragePooling1D(), tf.keras.layers.Dense(16, activation="relu"),
        tf.keras.layers.Dense(classes, activation="softmax"),
    ], name="fallwatch_1d_cnn")


def metric(report: dict, selected: str) -> float:
    return report["fall"]["f1"] if selected == "fall_f1" else report["macro_f1"]


def train_neural(name: str, model: tf.keras.Model, train_x: np.ndarray, train_y: np.ndarray,
                 val_x: np.ndarray, val_y: np.ndarray, config: dict, classes: list[str],
                 epochs: int, batch_size: int) -> tuple[dict, np.ndarray]:
    model.compile(optimizer="adam", loss="sparse_categorical_crossentropy", metrics=["accuracy"])
    callback = tf.keras.callbacks.EarlyStopping(monitor="val_loss", patience=config["models"]["early_stopping_patience"],
                                                restore_best_weights=True)
    model.fit(train_x, train_y, validation_data=(val_x, val_y), epochs=epochs,
              batch_size=batch_size, callbacks=[callback], verbose=2, class_weight=None)
    val_pred = model.predict(val_x, verbose=0).argmax(axis=1)
    return score_predictions(val_y, val_pred, classes), val_pred


def predict_tflite_probabilities(model_path: Path, values: np.ndarray) -> np.ndarray:
    """Run a TFLite artifact and return output probabilities after dequantization."""
    interpreter = tf.lite.Interpreter(model_path=str(model_path))
    interpreter.allocate_tensors()
    input_detail = interpreter.get_input_details()[0]
    output_detail = interpreter.get_output_details()[0]
    input_dtype = np.dtype(input_detail["dtype"])
    output_dtype = np.dtype(output_detail["dtype"])
    input_scale, input_zero = input_detail["quantization"]
    output_scale, output_zero = output_detail["quantization"]
    probabilities = []

    for sample in values:
        batch = sample[None, ...].astype(np.float32)
        if np.issubdtype(input_dtype, np.integer):
            if input_scale <= 0:
                raise ValueError(f"TFLite input has invalid quantization scale: {model_path}")
            limits = np.iinfo(input_dtype)
            batch = np.clip(np.rint(batch / input_scale + input_zero), limits.min, limits.max)
        interpreter.set_tensor(input_detail["index"], batch.astype(input_dtype, copy=False))
        interpreter.invoke()
        output = interpreter.get_tensor(output_detail["index"])
        if np.issubdtype(output_dtype, np.integer):
            if output_scale <= 0:
                raise ValueError(f"TFLite output has invalid quantization scale: {model_path}")
            output = (output.astype(np.float32) - output_zero) * output_scale
        probabilities.append(output.reshape(-1).astype(np.float32))

    return np.asarray(probabilities, dtype=np.float32)


def threshold_predictions(y_true: np.ndarray, probabilities: np.ndarray,
                          classes: list[str], threshold: float) -> dict:
    fall_index = classes.index("FALL")
    y_pred = np.full(len(y_true), classes.index("NORMAL"), dtype=np.int64)
    y_pred[probabilities[:, fall_index] >= threshold] = fall_index
    return score_predictions(y_true, y_pred, classes)


def select_fall_threshold(y_true: np.ndarray, probabilities: np.ndarray,
                          classes: list[str]) -> tuple[float, dict]:
    """Select the highest-precision threshold among validation FALL-F1 ties."""
    candidates = np.round(np.arange(0.05, 0.951, 0.01), 2)
    reports = [(float(threshold), threshold_predictions(y_true, probabilities, classes,
                                                        float(threshold)))
               for threshold in candidates]
    best_f1 = max(report["fall"]["f1"] for _, report in reports)
    tied = [(threshold, report) for threshold, report in reports
            if np.isclose(report["fall"]["f1"], best_f1)]
    return max(tied, key=lambda item: (item[1]["fall"]["precision"], item[0]))


def convert_models(models: dict[str, tf.keras.Model], train_x: np.ndarray, test_x: np.ndarray,
                   test_y: np.ndarray, val_x: np.ndarray, val_y: np.ndarray,
                   classes: list[str], firmware_fall_threshold: float, artifacts: Path) -> dict:
    results = {}
    for name, model in models.items():
        float_path = artifacts / f"{name}.tflite"
        converter = tf.lite.TFLiteConverter.from_keras_model(model)
        float_model = converter.convert()
        float_path.write_bytes(float_model)
        float_validation_scores = predict_tflite_probabilities(float_path, val_x)
        float_test_scores = predict_tflite_probabilities(float_path, test_x)
        selected_threshold, threshold_validation_metrics = select_fall_threshold(
            val_y, float_validation_scores, classes,
        )
        float_predictions = float_test_scores.argmax(axis=1)
        int8_path = artifacts / f"{name}_int8.tflite"
        int8_path.unlink(missing_ok=True)
        quantizer = tf.lite.TFLiteConverter.from_keras_model(model)
        quantizer.optimizations = [tf.lite.Optimize.DEFAULT]
        representative = train_x[np.linspace(0, len(train_x) - 1, min(200, len(train_x)), dtype=int)]
        quantizer.representative_dataset = lambda data=representative: ([sample[None, ...].astype(np.float32)] for sample in data)
        quantizer.target_spec.supported_ops = [tf.lite.OpsSet.TFLITE_BUILTINS_INT8]
        quantizer.inference_input_type = tf.int8
        quantizer.inference_output_type = tf.int8
        quantizer._experimental_enable_per_channel = True
        try:
            int8_model = quantizer.convert()
            int8_path.write_bytes(int8_model)
            int8_validation_scores = predict_tflite_probabilities(int8_path, val_x)
            int8_test_scores = predict_tflite_probabilities(int8_path, test_x)
            int8_predictions = int8_test_scores.argmax(axis=1)
            int8_result = {
                "path": str(int8_path), "size_bytes": len(int8_model), "conversion": "success",
                "test_metrics": score_predictions(test_y, int8_predictions, classes),
            }
        except (ValueError, RuntimeError) as exc:
            int8_result = {"conversion": "failed", "reason": str(exc)}
        float_metrics = score_predictions(test_y, float_predictions, classes)
        threshold_evaluation = {
            "threshold_selected_on": "validation split only",
            "selection_objective": "maximize FALL F1; break ties by FALL precision, then higher threshold",
            "validation_selected_threshold": selected_threshold,
            "validation_metrics_float32": threshold_validation_metrics,
            "test_metrics_float32_at_selected_threshold": threshold_predictions(
                test_y, float_test_scores, classes, selected_threshold,
            ),
            "firmware_default_threshold": firmware_fall_threshold,
            "test_metrics_float32_at_firmware_default": threshold_predictions(
                test_y, float_test_scores, classes, firmware_fall_threshold,
            ),
        }
        if int8_result["conversion"] == "success":
            threshold_evaluation["test_metrics_int8_at_selected_threshold"] = threshold_predictions(
                test_y, int8_test_scores, classes, selected_threshold,
            )
            threshold_evaluation["test_metrics_int8_at_firmware_default"] = threshold_predictions(
                test_y, int8_test_scores, classes, firmware_fall_threshold,
            )
        results[name] = {
            "float32": {
                "path": str(float_path), "size_bytes": len(float_model),
                "test_metrics": float_metrics,
            },
            "int8": int8_result,
            "quantization_comparison": ({
                "size_reduction_percent": (1 - len(int8_model) / len(float_model)) * 100
                    if int8_result["conversion"] == "success" else None,
                "accuracy_delta_percentage_points": (
                    int8_result["test_metrics"]["accuracy"] - float_metrics["accuracy"]
                ) * 100 if int8_result["conversion"] == "success" else None,
                "fall_f1_delta_percentage_points": (
                    int8_result["test_metrics"]["fall"]["f1"] - float_metrics["fall"]["f1"]
                ) * 100 if int8_result["conversion"] == "success" else None,
            }),
            "threshold_evaluation": threshold_evaluation,
            "note": "Metric TFLite đo offline trên test split; chưa đo latency/RAM/Flash hoặc xác nhận inference trên ESP32-S3.",
        }
    return results


def write_firmware_header(model_path: Path, header_path: Path, mean: np.ndarray,
                          std: np.ndarray, channels: list[str], classes: list[str],
                          window_samples: int, sampling_rate_hz: float) -> dict:
    model_bytes = model_path.read_bytes()
    digest = hashlib.sha256(model_bytes).hexdigest()
    interpreter = tf.lite.Interpreter(model_content=model_bytes)
    input_details = interpreter.get_input_details()
    output_details = interpreter.get_output_details()
    if len(input_details) != 1 or len(output_details) != 1:
        raise ValueError("Firmware V1 expects exactly one TFLite input tensor and one output tensor")
    validate_firmware_contract(
        input_details[0]["shape"], output_details[0]["shape"],
        np.dtype(input_details[0]["dtype"]).name, np.dtype(output_details[0]["dtype"]).name,
        channels, classes, window_samples, mean.reshape(-1).tolist(), std.reshape(-1).tolist(),
    )
    operators = sorted({item["op_name"] for item in interpreter._get_ops_details()
                        if item["op_name"] != "DELEGATE"})
    unsupported = sorted(set(operators) - TFLM_RESOLVER_METHODS.keys())
    if unsupported:
        raise ValueError(f"Model có operator chưa hỗ trợ trong resolver TFLite Micro: {unsupported}")

    def float_array(values: np.ndarray) -> str:
        def literal(value: float) -> str:
            number = f"{float(value):.9g}"
            if "." not in number and "e" not in number.lower():
                number += ".0"
            return f"{number}f"
        return ", ".join(literal(value) for value in values.reshape(-1))

    lines = [
        GENERATED_HEADER_MARKER,
        "#pragma once",
        "#include <cstddef>",
        "#include <cstdint>",
        '#include "tensorflow/lite/micro/micro_mutable_op_resolver.h"',
        f'#define FALLWATCH_MODEL_VERSION "sha256-{digest[:16]}"',
        f"#define FALLWATCH_WINDOW_SAMPLES {window_samples}",
        f"#define FALLWATCH_MODEL_SAMPLE_RATE_HZ {int(round(sampling_rate_hz))}",
        f"#define FALLWATCH_CHANNEL_COUNT {len(channels)}",
        f"#define FALLWATCH_CLASS_COUNT {len(classes)}",
        "static const unsigned char g_fallwatch_model[] __attribute__((aligned(16))) = {",
    ]
    for offset in range(0, len(model_bytes), 12):
        lines.append("  " + ", ".join(f"0x{value:02x}" for value in model_bytes[offset:offset + 12]) + ",")
    lines.extend([
        "};",
        "static constexpr std::size_t g_fallwatch_model_len = sizeof(g_fallwatch_model);",
        f"static constexpr float g_fallwatch_channel_mean[{len(channels)}] = {{{float_array(mean)}}};",
        f"static constexpr float g_fallwatch_channel_std[{len(channels)}] = {{{float_array(std)}}};",
        f"static constexpr const char* g_fallwatch_channels[{len(channels)}] = {{"
        + ", ".join(json.dumps(channel) for channel in channels) + "};",
        f"static constexpr const char* g_fallwatch_classes[{len(classes)}] = {{"
        + ", ".join(json.dumps(label) for label in classes) + "};",
        f"using FallwatchOpResolver = tflite::MicroMutableOpResolver<{len(operators)}>;",
        "inline TfLiteStatus RegisterFallwatchOps(FallwatchOpResolver& resolver) {",
    ])
    lines.extend(f"  if (resolver.{TFLM_RESOLVER_METHODS[name]}() != kTfLiteOk) return kTfLiteError;"
                 for name in operators)
    lines.extend([
        "  return kTfLiteOk;",
        "}",
        "",
    ])
    header_path.parent.mkdir(parents=True, exist_ok=True)
    header_path.write_text("\n".join(lines), encoding="utf-8")
    return {"path": str(header_path), "size_bytes": header_path.stat().st_size,
            "model_sha256": digest, "model_version": f"sha256-{digest[:16]}"}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=ROOT / "data/processed/dataset.npz")
    parser.add_argument("--metadata", type=Path, default=ROOT / "data/processed/metadata.json")
    parser.add_argument("--config", type=Path, default=ROOT / "config/default.json")
    parser.add_argument("--artifacts", type=Path, default=ROOT / "artifacts")
    parser.add_argument("--firmware-header", type=Path,
                        default=ROOT.parent / "firmware/fallwatch_mqtt/model_data.h")
    parser.add_argument("--report", type=Path, default=ROOT / "reports/generated/model_report.json")
    args = parser.parse_args()
    config = json.loads(args.config.read_text(encoding="utf-8"))
    # Reuse the configured split seed for neural-network initialization and shuffling.
    tf.keras.utils.set_random_seed(config["split"]["seed"])
    metadata = json.loads(args.metadata.read_text(encoding="utf-8"))
    classes = metadata["classes"]
    deployment_compatible, deployment_reason = firmware_deployment_status(
        metadata.get("placement_counts", {}), config.get("deployment_placement", "wrist"),
        metadata.get("sensor_model_counts", {}), config.get("deployment_sensor_model", "MPU6050"),
        metadata.get("sampling_rate_hz"),
        config.get("deployment_sampling_rate_hz", metadata.get("sampling_rate_hz")),
    )
    if not deployment_compatible:
        invalidate_generated_firmware_export(
            args.firmware_header, args.artifacts / "fallwatch_v1.tflite",
        )
    dataset = np.load(args.data)
    train_x, train_y = dataset["train_x"], dataset["train_y"]
    val_x, val_y = dataset["validation_x"], dataset["validation_y"]
    test_x, test_y = dataset["test_x"], dataset["test_y"]
    if classes != ["NORMAL", "FALL"]:
        raise ValueError("V1 yêu cầu classes đúng thứ tự ['NORMAL', 'FALL']")

    # Fit preprocessing only on training windows to avoid validation/test leakage.
    mean = train_x.mean(axis=(0, 1), keepdims=True)
    std = train_x.std(axis=(0, 1), keepdims=True)
    std[std < 1e-8] = 1.0
    norm = lambda x: ((x - mean) / std).astype(np.float32)
    train_n, val_n, test_n = norm(train_x), norm(val_x), norm(test_x)
    args.artifacts.mkdir(parents=True, exist_ok=True)
    args.report.parent.mkdir(parents=True, exist_ok=True)
    (args.artifacts / "normalization.json").write_text(json.dumps({
        "channel_mean": mean.reshape(-1).tolist(), "channel_std": std.reshape(-1).tolist(),
        "channels": metadata["channels"],
    }, indent=2), encoding="utf-8")

    models_config = config["models"]
    firmware_fall_threshold = float(config.get("firmware_fall_threshold", 0.80))
    if not 0.0 < firmware_fall_threshold < 1.0:
        raise ValueError("firmware_fall_threshold phải nằm giữa 0 và 1")
    tree = DecisionTreeClassifier(max_depth=models_config["feature_tree_max_depth"],
                                  class_weight="balanced", random_state=config["split"]["seed"])
    tree.fit(features(train_x), train_y)
    all_val: dict[str, dict] = {"feature_tree": score_predictions(val_y, tree.predict(features(val_x)), classes)}
    neural_models = {
        "mlp": build_mlp(train_n.shape[1:], len(classes)),
        "cnn_1d": build_cnn(train_n.shape[1:], len(classes)),
    }
    for name, model in neural_models.items():
        epochs = models_config["mlp_epochs"] if name == "mlp" else models_config["cnn_epochs"]
        batch = models_config["mlp_batch_size"] if name == "mlp" else models_config["cnn_batch_size"]
        all_val[name], _ = train_neural(name, model, train_n, train_y, val_n, val_y,
                                        config, classes, epochs, batch)
        model.save(args.artifacts / f"{name}.keras")

    selection = config["selection_metric"]
    deployable = {name: all_val[name] for name in neural_models}
    ranking = sorted(deployable, key=lambda name: (metric(deployable[name], selection),
                                                all_val[name]["macro_f1"]), reverse=True)
    winner = ranking[0]
    predictions = {"feature_tree": tree.predict(features(test_x))}
    for name, model in neural_models.items():
        predictions[name] = model.predict(test_n, verbose=0).argmax(axis=1)
    # Test metrics are computed once for the predeclared comparison, after selection by validation only.
    test_reports = {name: score_predictions(test_y, pred, classes) for name, pred in predictions.items()}

    tree_text = export_text(tree, feature_names=[f"f{i}" for i in range(features(train_x).shape[1])])
    (args.artifacts / "feature_tree.txt").write_text(tree_text, encoding="utf-8")
    conversion = convert_models({winner: neural_models[winner]}, train_n, test_n, test_y,
                                val_n, val_y, classes, firmware_fall_threshold, args.artifacts)
    selected_export = conversion[winner]
    firmware_export = None
    if selected_export["float32"].get("path"):
        if deployment_compatible:
            selected_model_path = args.artifacts / "fallwatch_v1.tflite"
            shutil.copyfile(args.artifacts / f"{winner}.tflite", selected_model_path)
            firmware_export = write_firmware_header(
                selected_model_path, args.firmware_header, mean, std,
                metadata["channels"], classes, metadata["window_size_samples"],
                metadata["sampling_rate_hz"],
            )
        else:
            firmware_export = {"status": "blocked", "reason": deployment_reason}
    report = {
        "dataset_metadata": {
            "dataset_name": config.get("dataset_name", "IMU dataset"),
            "group_by": metadata.get("group_by"),
            "window_size_samples": metadata.get("window_size_samples"),
            "window_duration_seconds": metadata.get("window_duration_seconds"),
            "window_counts": metadata.get("window_counts", {}),
            "placement_counts": metadata.get("placement_counts", {}),
            "sensor_model_counts": metadata.get("sensor_model_counts", {}),
            "source_reference_counts": metadata.get("source_reference_counts", {}),
            "license_counts": metadata.get("license_counts", {}),
            "training_sampling_rate_hz": metadata.get("sampling_rate_hz"),
        },
        "data_provenance": metadata.get("data_provenance", {
            "source_kind_counts": {"UNKNOWN": 1}, "source_is_independently_verified": False,
        }),
        "split_policy": "group/session split before windowing; no group overlap",
        "model_selection": {"metric": selection, "winner": winner,
                            "candidate_models": list(deployable),
                            "feature_tree_role": "non-deployable baseline; not eligible for TFLite winner",
                            "validation_ranking": ranking,
                            "validation_metrics": all_val},
        "test_metrics": test_reports,
        "firmware_fall_threshold": firmware_fall_threshold,
        "tflite_exports": conversion,
        "selected_training_artifact": f"artifacts/{winner}.tflite",
        "selected_deployment_artifact": "artifacts/fallwatch_v1.tflite" if deployment_compatible else None,
        "deployment_compatibility": {
            "ready": deployment_compatible,
            "target_placement": config.get("deployment_placement", "wrist"),
            "target_sensor_model": config.get("deployment_sensor_model", "MPU6050"),
            "target_sampling_rate_hz": config.get("deployment_sampling_rate_hz", metadata.get("sampling_rate_hz")),
            "observed_sampling_rate_hz": metadata.get("sampling_rate_hz"),
            "observed_placement_counts": metadata.get("placement_counts", {}),
            "observed_sensor_model_counts": metadata.get("sensor_model_counts", {}),
            "reason": deployment_reason,
        },
        "normalization_artifact": "artifacts/normalization.json",
        "firmware_header_export": firmware_export,
        "limits": ["Kết quả chỉ phản ánh các bản ghi đã thu, chưa phải xác nhận an toàn lâm sàng.",
                   "Cần đo inference, RAM, Flash và kiểm tra định dạng TFLite Micro trên ESP32-S3."],
    }
    args.report.write_text(json.dumps(report, indent=2), encoding="utf-8")
    print(f"Model được chọn theo validation {selection}: {winner}")
    print(f"Báo cáo: {args.report}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError) as exc:
        raise SystemExit(f"Lỗi huấn luyện: {exc}") from exc
