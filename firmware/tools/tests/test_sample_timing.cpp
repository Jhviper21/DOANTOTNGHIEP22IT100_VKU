#include <cassert>
#include <cstdint>

#include "sample_timing.h"

int main() {
  constexpr uint32_t maxGapMs = 50;
  assert(!fallwatch::sampleGapExceeded(100, 149, maxGapMs));
  assert(!fallwatch::sampleGapExceeded(100, 150, maxGapMs));
  assert(fallwatch::sampleGapExceeded(100, 151, maxGapMs));

  // millis() wraps at UINT32_MAX; a 48 ms interval across wrap is still contiguous.
  assert(!fallwatch::sampleGapExceeded(0xfffffff0u, 0x20u, maxGapMs));
  assert(fallwatch::sampleGapExceeded(0xfffffff0u, 0x40u, maxGapMs));
}
