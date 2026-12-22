#pragma once

#include <cstdint>

namespace fallwatch {

// Unsigned subtraction also handles millis() rollover for realistic sample gaps.
constexpr bool sampleGapExceeded(uint32_t previousSampleAt, uint32_t currentSampleAt,
                                 uint32_t maximumGapMs) {
  return static_cast<uint32_t>(currentSampleAt - previousSampleAt) > maximumGapMs;
}

}  // namespace fallwatch
