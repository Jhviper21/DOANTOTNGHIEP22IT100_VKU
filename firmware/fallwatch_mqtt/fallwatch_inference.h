#pragma once

#include <Arduino.h>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <new>

#if FALLWATCH_ENABLE_TINYML && __has_include("model_data.h")
#include "esp_heap_caps.h"
#include "model_data.h"
#include "tensorflow/lite/micro/micro_interpreter.h"
#include "tensorflow/lite/schema/schema_generated.h"
#define FALLWATCH_HAS_TFLM_MODEL 1
#else
#define FALLWATCH_HAS_TFLM_MODEL 0
#endif

#if FALLWATCH_ENABLE_TINYML && !FALLWATCH_HAS_TFLM_MODEL
#error "TinyML is enabled but firmware/fallwatch_mqtt/model_data.h is missing. Train and export a compatible MPU6050 model first."
#endif

#ifndef FALLWATCH_WINDOW_SAMPLES
#define FALLWATCH_WINDOW_SAMPLES 100
#endif
#ifndef FALLWATCH_CHANNEL_COUNT
#define FALLWATCH_CHANNEL_COUNT 6
#endif
#ifndef FALLWATCH_CLASS_COUNT
#define FALLWATCH_CLASS_COUNT 2
#endif

class FallwatchInference {
 public:
  FallwatchInference() = default;
  FallwatchInference(const FallwatchInference&) = delete;
  FallwatchInference& operator=(const FallwatchInference&) = delete;
  ~FallwatchInference() { reset(); }

  bool begin() {
#if FALLWATCH_HAS_TFLM_MODEL
    reset();
    const tflite::Model* model = tflite::GetModel(g_fallwatch_model);
    if (model == nullptr || model->version() != TFLITE_SCHEMA_VERSION) return false;

    resolver_ = new (std::nothrow) FallwatchOpResolver();
    if (resolver_ == nullptr || RegisterFallwatchOps(*resolver_) != kTfLiteOk) return fail();
    arena_ = static_cast<uint8_t*>(heap_caps_malloc(kTensorArenaBytes,
        MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT));
    if (arena_ == nullptr) {
      arena_ = static_cast<uint8_t*>(heap_caps_malloc(kTensorArenaBytes,
          MALLOC_CAP_INTERNAL | MALLOC_CAP_8BIT));
    }
    if (arena_ == nullptr) return fail();

    interpreter_ = new (std::nothrow) tflite::MicroInterpreter(
        model, *resolver_, arena_, kTensorArenaBytes);
    if (interpreter_ == nullptr || interpreter_->AllocateTensors() != kTfLiteOk) return fail();
    input_ = interpreter_->input(0);
    output_ = interpreter_->output(0);
    if (!validTensors()) return fail();
    ready_ = true;
    return true;
#else
    return false;
#endif
  }

  bool ready() const { return ready_; }

  bool infer(const float samples[FALLWATCH_WINDOW_SAMPLES][FALLWATCH_CHANNEL_COUNT],
             float& fallProbability, uint32_t& inferenceMs) {
#if FALLWATCH_HAS_TFLM_MODEL
    if (!ready_ || input_ == nullptr || output_ == nullptr) return false;
    float* input = input_->data.f;
    for (size_t time = 0; time < FALLWATCH_WINDOW_SAMPLES; ++time) {
      for (size_t channel = 0; channel < FALLWATCH_CHANNEL_COUNT; ++channel) {
        const float value = samples[time][channel];
        if (!std::isfinite(value) || !std::isfinite(g_fallwatch_channel_std[channel]) ||
            g_fallwatch_channel_std[channel] <= 0.0f) return false;
        input[time * FALLWATCH_CHANNEL_COUNT + channel] =
            (value - g_fallwatch_channel_mean[channel]) / g_fallwatch_channel_std[channel];
      }
    }
    const uint32_t startedAt = millis();
    const TfLiteStatus status = interpreter_->Invoke();
    inferenceMs = millis() - startedAt;
    if (status != kTfLiteOk) return false;
    fallProbability = output_->data.f[1];
    return std::isfinite(fallProbability) && fallProbability >= 0.0f && fallProbability <= 1.0f;
#else
    (void)samples;
    (void)fallProbability;
    (void)inferenceMs;
    return false;
#endif
  }

  static constexpr const char* modelVersion() {
#if FALLWATCH_HAS_TFLM_MODEL
    return FALLWATCH_MODEL_VERSION;
#else
    return nullptr;
#endif
  }

 private:
  static constexpr size_t kTensorArenaBytes = 96 * 1024;
  bool ready_ = false;
#if FALLWATCH_HAS_TFLM_MODEL
  FallwatchOpResolver* resolver_ = nullptr;
  tflite::MicroInterpreter* interpreter_ = nullptr;
  uint8_t* arena_ = nullptr;
  TfLiteTensor* input_ = nullptr;
  TfLiteTensor* output_ = nullptr;

  bool validTensors() const {
    if (input_ == nullptr || output_ == nullptr || input_->type != kTfLiteFloat32 ||
        output_->type != kTfLiteFloat32 || input_->dims == nullptr || output_->dims == nullptr) return false;
    return input_->dims->size == 3 && input_->dims->data[0] == 1 &&
        input_->dims->data[1] == FALLWATCH_WINDOW_SAMPLES &&
        input_->dims->data[2] == FALLWATCH_CHANNEL_COUNT &&
        output_->dims->size == 2 && output_->dims->data[0] == 1 &&
        output_->dims->data[1] == FALLWATCH_CLASS_COUNT && FALLWATCH_CLASS_COUNT == 2;
  }

  bool fail() {
    reset();
    return false;
  }

  void reset() {
    ready_ = false;
    delete interpreter_;
    interpreter_ = nullptr;
    delete resolver_;
    resolver_ = nullptr;
    input_ = nullptr;
    output_ = nullptr;
    if (arena_ != nullptr) heap_caps_free(arena_);
    arena_ = nullptr;
  }
#else
  bool fail() { ready_ = false; return false; }
  void reset() { ready_ = false; }
#endif
};
