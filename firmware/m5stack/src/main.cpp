#include <M5Unified.h>

#include <cstring>

#include "extras.h"
#include "model.h"
#include "net.h"
#include "ui.h"

namespace {

xtal::AppState state;  // over 4 KB, too much for the loop stack
char selectedId[sizeof(xtal::Ticker::id)] = "";

xtal::Extras extras;
xtal::Chatter chatter;
xtal::Page page = xtal::Page::Prices;
size_t question = 0;
xtal::Question asked{};
uint32_t watchedAtMs = 0;

// Left opens the questions and right the chatter, or goes back to the prices. Middle moves on.
void pressButtons() {
  using xtal::Page;
  const size_t count = extras.questions.count;
  if (M5.BtnC.wasPressed()) {
    page = page == Page::Prices ? Page::Chatter : Page::Prices;
  } else if (M5.BtnA.wasPressed()) {
    const bool waiting = extras.answer.state == xtal::AskState::Waiting;
    if (page == Page::Ask && count > 0) {
      if (!waiting) {
        asked = extras.questions.items[question];
        xtal::netAsk(asked);
        extras.answer.state = xtal::AskState::Waiting;  // until the next copy, so an old answer never shows
      }
      page = Page::Answer;
    } else if (page != Page::Answer || !waiting) {
      page = Page::Ask;
    }
  } else if (M5.BtnB.wasPressed() && page == Page::Ask && count > 0) {
    question = (question + 1) % count;
  }
  xtal::netSetPage(page);
}

constexpr int kSpeakerPin = 25;

xtal::Battery battery{-1, false};
uint32_t batteryReadAtMs = 0;
constexpr uint32_t kBatteryMs = 5000;

void readBattery() {
  const xtal::Battery next{static_cast<int8_t>(M5.Power.getBatteryLevel()), M5.Power.isCharging()};
  if (next.level != battery.level || next.charging != battery.charging) {
    Serial.printf("battery: level %d, charging %d\n", next.level, next.charging);
  }
  battery = next;
}

}  // namespace

void setup() {
  auto config = M5.config();
  config.internal_spk = false;
  config.internal_mic = false;
  config.internal_imu = false;
  config.internal_rtc = false;
  M5.begin(config);
  Serial.begin(115200);  // for the "net: link" lines; M5.begin leaves it off by default

  // Left floating, this pin makes the speaker amplifier hiss.
  pinMode(kSpeakerPin, OUTPUT);
  digitalWrite(kSpeakerPin, LOW);

  readBattery();
  xtal::uiBegin();  // before the network, while there is still one large free block of memory
  xtal::netBegin();
}

void loop() {
  M5.update();
  xtal::netCopyState(state);
  const uint32_t now = millis();  // after the copy, so the wallet is never newer than `now`

  xtal::netCopyExtras(extras);
  if (question >= extras.questions.count) question = 0;

  if (state.hasWallet && state.walletAtMs != watchedAtMs) {
    watchedAtMs = state.walletAtMs;
    chatter.watch(state.wallet, watchedAtMs);
  }
  const bool open = xtal::pagesOpen(state, now);
  const bool nextCoin = open && page == xtal::Page::Prices && M5.BtnB.wasPressed();
  if (open) pressButtons();
  if (open && page == xtal::Page::Chatter) xtal::netStepChatter(chatter, now);

  const xtal::Wallet& wallet = state.wallet;
  size_t selected = 0;
  if (state.hasWallet && wallet.tickerCount > 0) {
    selected = xtal::findTicker(wallet, selectedId);
    if (nextCoin) selected = (selected + 1) % wallet.tickerCount;
    std::memcpy(selectedId, wallet.tickers[selected].id, sizeof(selectedId));
  }

  if (now - batteryReadAtMs >= kBatteryMs) {
    batteryReadAtMs = now;
    readBattery();
  }
  xtal::uiDraw(state, selected, now, battery, {page, extras, question, asked.text, chatter});
  delay(20);
}
