#pragma once

#include "extras.h"
#include "model.h"

namespace xtal {

void uiBegin();
// The battery chip reports 0, 25, 50, 75 or 100. A level below 0 means it could not be read, and nothing is drawn.
struct Battery {
  int8_t level;
  bool charging;
};

// The page the buttons chose. It is drawn only while prices could be: problems and a closed market come first.
struct PageState {
  Page page;
  const Extras& extras;
  size_t question;     // the marked one on the Ask page
  const char* asked;   // the question on the Answer page
  const Chatter& chatter;
};
bool pagesOpen(const AppState& state, uint32_t nowMs);

void uiDraw(const AppState& state, size_t selected, uint32_t nowMs, const Battery& battery, const PageState& pages);

}  // namespace xtal
