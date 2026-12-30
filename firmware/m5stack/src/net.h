#pragma once

#include "extras.h"
#include "model.h"

namespace xtal {

void netBegin();
void netCopyState(AppState& out);

// Questions and chatter are fetched only while their page is open.
void netSetPage(Page page);
void netCopyExtras(Extras& out);
// Sends one question. Ignored while another is waiting for its answer.
void netAsk(const Question& question);
// Runs the feed on the lines fetched last. Does nothing before the first ones arrive.
void netStepChatter(Chatter& chatter, uint32_t nowMs);

}  // namespace xtal
