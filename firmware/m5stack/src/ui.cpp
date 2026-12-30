#include "ui.h"

#include <M5Unified.h>

#include <cstdio>
#include <cstring>

namespace xtal {
namespace {

enum Color : uint8_t { Black, Panel, Grey, White, Green, Red, Amber, kColorCount };
constexpr uint32_t kRgb[kColorCount] = {0x000000, 0x202428, 0xA8B0B8, 0xFFFFFF, 0x30E070, 0xFF6060, 0xFFC040};

constexpr int kWidth = 320;
constexpr int kHeight = 240;
constexpr int kMargin = 8;
constexpr uint32_t kShowAgeMs = 10000;

// 4 bits per pixel: 320 x 240 / 2 = 38,400 bytes. 8 bits would take 76,800, which TLS needs more.
M5Canvas canvas(&M5.Display);
bool useCanvas = false;

LovyanGFX& gfx() {
  if (useCanvas) return canvas;
  return M5.Display;
}

// The canvas takes palette indexes, the display takes RGB. Must stay uint32_t: M5GFX reads the format from the type.
uint32_t color(Color c) { return useCanvas ? static_cast<uint32_t>(c) : kRgb[c]; }

// Everything on screen, so an unchanged frame can be skipped. Always zeroed first, because it is compared with memcmp.
struct View {
  Screen screen;
  Link link;
  MarketStatus status;
  bool hasMoney;
  bool hasTicker;
  int8_t direction;
  char symbol[16];
  char position[16];
  char notice[40];
  char price[40];
  char change[56];
  char coins[40];
  char value[40];
  char cash[40];
  char total[40];
};

View shown;
bool hasShown = false;

using Font = lgfx::GFXfont;
const Font* const kPriceFonts[] = {&fonts::DejaVu72, &fonts::DejaVu56, &fonts::DejaVu40, &fonts::DejaVu24,
                                   &fonts::DejaVu18, &fonts::DejaVu12, &fonts::DejaVu9};
const Font* const kTitleFonts[] = {&fonts::FreeSansBold18pt7b, &fonts::FreeSansBold12pt7b, &fonts::FreeSansBold9pt7b,
                                   &fonts::DejaVu9};
const Font* const kTextFonts[] = {&fonts::DejaVu18, &fonts::DejaVu12, &fonts::DejaVu9};
const Font* const kChangeFonts[] = {&fonts::DejaVu24, &fonts::DejaVu18, &fonts::DejaVu12, &fonts::DejaVu9};
const Font* const kLabelFonts[] = {&fonts::DejaVu12, &fonts::DejaVu9};

// Draws in the first font that fits `maxWidth`.
template <size_t N>
void drawFitted(const char* text, int x, int y, int maxWidth, textdatum_t datum, const Font* const (&fontList)[N],
                Color c) {
  LovyanGFX& g = gfx();
  for (const Font* font : fontList) {
    g.setFont(font);
    if (g.textWidth(text) <= maxWidth) break;
  }
  g.setTextDatum(datum);
  g.setTextColor(color(c));
  g.drawString(text, x, y);
}

void drawAmount(const char* label, const char* amount, int x, int y) {
  constexpr int kColumn = kWidth / 2 - kMargin - 4;
  drawFitted(label, x, y, kColumn, textdatum_t::top_left, kLabelFonts, Grey);
  drawFitted(amount, x, y + 25, kColumn, textdatum_t::middle_left, kTextFonts, White);
}

void drawMoneyStrip(const View& v) {
  gfx().fillRect(0, 180, kWidth, 40, color(Panel));
  drawAmount("Cash (XT)", v.cash, kMargin, 183);
  drawAmount("Total worth (XT)", v.total, kWidth / 2 + 4, 183);
}

void drawTicker(const View& v) {
  drawFitted(v.symbol, kMargin, 20, 210, textdatum_t::middle_left, kTitleFonts, White);
  drawFitted(v.position, kWidth - kMargin, 20, 85, textdatum_t::middle_right, kTextFonts, Grey);
  drawFitted(v.notice, kWidth / 2, 45, kWidth - 2 * kMargin, textdatum_t::middle_center, kTextFonts, Amber);

  const Color changeColor = v.direction > 0 ? Green : v.direction < 0 ? Red : Grey;
  drawFitted(v.price, kWidth / 2, 87, kWidth - 2 * kMargin, textdatum_t::middle_center, kPriceFonts, White);
  drawFitted(v.change, kWidth / 2, 125, kWidth - 2 * kMargin, textdatum_t::middle_center, kChangeFonts, changeColor);

  drawAmount("Coins held", v.coins, kMargin, 142);
  drawAmount("Value (XT)", v.value, kWidth / 2 + 4, 142);
  drawMoneyStrip(v);

  drawFitted("Next", kWidth / 2, 230, 100, textdatum_t::middle_center, kTextFonts, White);
}

// `body` has one line of text per line on screen.
void drawMessage(const char* title, const char* body, Color titleColor) {
  drawFitted(title, kWidth / 2, 28, kWidth - 2 * kMargin, textdatum_t::middle_center, kTitleFonts, titleColor);
  int y = 68;
  while (*body != '\0') {
    char line[48];
    const size_t length = std::strcspn(body, "\n");
    std::snprintf(line, sizeof(line), "%.*s", static_cast<int>(length), body);
    drawFitted(line, kWidth / 2, y, kWidth - 2 * kMargin, textdatum_t::middle_center, kTextFonts, White);
    y += 24;
    body += length;
    if (*body == '\n') body++;
  }
}

void drawMarketClosed(const View& v) {
  switch (v.status) {
    case MarketStatus::Halted:
      drawMessage("Trading halted", "XTAL stopped trading for\nnow. Prices come back here\non their own.", Amber);
      break;
    case MarketStatus::Pending:
      drawMessage("Market not open yet", "The season has not started.\nPrices appear when it opens.", Amber);
      break;
    default:
      drawMessage("Market closed", "No season is open right now.\nPrices come back when\nthe next one opens.", Amber);
      break;
  }
  drawFitted(v.notice, kWidth / 2, 156, kWidth - 2 * kMargin, textdatum_t::middle_center, kTextFonts, Amber);
  if (v.hasMoney) drawMoneyStrip(v);
}

void drawView(const View& v) {
  gfx().fillScreen(color(Black));
  switch (v.screen) {
    case Screen::Setup:
      drawMessage("Setup needed", "Put your Wi-Fi name, Wi-Fi\npassword and XTAL key in\nsecrets.h, then load the\nfirmware again.",
                  Amber);
      break;
    case Screen::Connecting:
      if (v.link == Link::Loading) {
        drawMessage("Connecting to XTAL", "Wi-Fi is working.\nGetting your prices.", White);
      } else {
        drawMessage("Connecting to Wi-Fi",
                    "If this takes over a minute,\ncheck the Wi-Fi name and\npassword in secrets.h, then\n"
                    "load the firmware again.\nOnly 2.4 GHz Wi-Fi works.",
                    White);
      }
      break;
    case Screen::WifiLost:
      drawMessage("Wi-Fi lost", "Reconnecting on its own.\nIf it stays like this, check\nthat your Wi-Fi is on.", Amber);
      break;
    case Screen::KeyRefused:
      drawMessage("Key refused",
                  "XTAL may be having trouble,\nso wait a few minutes first.\nIf this stays, check or replace\n"
                  "the key in XTAL Settings.\nPut a new key in secrets.h and\nload the firmware again.",
                  Red);
      break;
    case Screen::AccountRefused:
      drawMessage("Account refused",
                  "XTAL did not accept this\naccount. It may be suspended\nor not be a player.\n"
                  "Sign in at xtal-market.com\nto check.",
                  Red);
      break;
    case Screen::Unavailable:
      drawMessage("XTAL unavailable",
                  "No usable answer from XTAL.\nTrying again on its own.\nIf this stays, check that\nyour internet is working.",
                  Amber);
      break;
    case Screen::NotInSeason:
      drawMessage("Not in this season", "Your account has no wallet\nin this season.\nSign in at xtal-market.com\nto check.",
                  Amber);
      break;
    case Screen::MarketClosed:
      drawMarketClosed(v);
      break;
    case Screen::Ticker:
      if (v.hasTicker) {
        drawTicker(v);
      } else {
        drawMessage("No tickers yet", "The market is open but has\nnothing listed. Tickers appear\nhere on their own.", Amber);
        drawMoneyStrip(v);
      }
      break;
  }
}

void fillView(const AppState& state, size_t selected, uint32_t nowMs, View& v) {
  v.screen = chooseScreen(state, nowMs);
  if (v.screen == Screen::Connecting) v.link = state.link;
  if (v.screen != Screen::Ticker && v.screen != Screen::MarketClosed) return;

  const Wallet& wallet = state.wallet;
  v.status = wallet.status;
  v.hasMoney = wallet.inSeason;
  if (v.hasMoney) {
    formatCash(wallet.cash, v.cash, sizeof(v.cash));
    formatCash(wallet.netWorth, v.total, sizeof(v.total));
  }

  char age[24] = "";
  const uint32_t ageMs = nowMs - state.walletAtMs;
  if (ageMs > kShowAgeMs) std::snprintf(age, sizeof(age), "%u seconds old", static_cast<unsigned>(ageMs / 1000));

  v.hasTicker = v.screen == Screen::Ticker && selected < wallet.tickerCount;
  const bool paused = v.hasTicker && wallet.tickers[selected].paused;
  std::snprintf(v.notice, sizeof(v.notice), "%s%s%s", paused ? "Paused" : "", paused && age[0] ? ", " : "", age);
  if (!v.hasTicker) return;

  const Ticker& ticker = wallet.tickers[selected];
  std::snprintf(v.symbol, sizeof(v.symbol), "%s", ticker.symbol);
  std::snprintf(v.position, sizeof(v.position), "%u/%u", static_cast<unsigned>(selected + 1),
                static_cast<unsigned>(wallet.tickerCount));
  formatPrice(ticker.priceE4, v.price, sizeof(v.price));
  char percent[40];
  formatPercent(ticker.changeBps, percent, sizeof(percent));
  std::snprintf(v.change, sizeof(v.change), "%s this season", percent);
  v.direction = (ticker.changeBps > 0) - (ticker.changeBps < 0);
  formatCoins(ticker.heldCoins, v.coins, sizeof(v.coins));
  formatCash(ticker.heldValue, v.value, sizeof(v.value));
}

}  // namespace

void uiBegin() {
  canvas.setColorDepth(4);
  useCanvas = canvas.createSprite(kWidth, kHeight) != nullptr && canvas.hasPalette();
  for (size_t i = 0; useCanvas && i < kColorCount; i++) canvas.setPaletteColor(i, kRgb[i]);
}

void uiDraw(const AppState& state, size_t selected, uint32_t nowMs) {
  View next;
  std::memset(&next, 0, sizeof(next));
  fillView(state, selected, nowMs, next);
  if (hasShown && std::memcmp(&next, &shown, sizeof(next)) == 0) return;

  M5.Display.startWrite();
  drawView(next);
  if (useCanvas) canvas.pushSprite(0, 0);
  M5.Display.endWrite();

  std::memcpy(&shown, &next, sizeof(next));
  hasShown = true;
}

}  // namespace xtal
