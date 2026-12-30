#pragma once

#include "model.h"

namespace xtal {

void uiBegin();
// The battery chip reports 0, 25, 50, 75 or 100. A level below 0 means it could not be read, and nothing is drawn.
struct Battery {
  int8_t level;
  bool charging;
};

void uiDraw(const AppState& state, size_t selected, uint32_t nowMs, const Battery& battery);

}  // namespace xtal
