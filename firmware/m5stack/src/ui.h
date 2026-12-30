#pragma once

#include "model.h"

namespace xtal {

void uiBegin();
void uiDraw(const AppState& state, size_t selected, uint32_t nowMs);

}  // namespace xtal
