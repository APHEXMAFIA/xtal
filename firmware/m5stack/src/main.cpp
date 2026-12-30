#include <M5Unified.h>

#include <cstring>

#include "model.h"
#include "net.h"
#include "ui.h"

namespace {

xtal::AppState state;  // over 4 KB, too much for the loop stack
char selectedId[sizeof(xtal::Ticker::id)] = "";

constexpr int kSpeakerPin = 25;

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

  xtal::uiBegin();  // before the network, while there is still one large free block of memory
  xtal::netBegin();
}

void loop() {
  M5.update();
  xtal::netCopyState(state);
  const uint32_t now = millis();  // after the copy, so the wallet is never newer than `now`

  const xtal::Wallet& wallet = state.wallet;
  size_t selected = 0;
  if (state.hasWallet && wallet.tickerCount > 0) {
    selected = xtal::findTicker(wallet, selectedId);
    if (M5.BtnB.wasPressed() && xtal::chooseScreen(state, now) == xtal::Screen::Ticker) {
      selected = (selected + 1) % wallet.tickerCount;
    }
    std::memcpy(selectedId, wallet.tickers[selected].id, sizeof(selectedId));
  }

  xtal::uiDraw(state, selected, now);
  delay(20);
}
