#include "model.h"

#include <ArduinoJson.h>

#include <charconv>
#include <cstring>
#include <memory>
#include <new>

namespace xtal {
namespace {

// The API sends every integer as a string. from_chars accepts only an optional '-' and digits, and reports overflow.
bool readInt(JsonVariantConst value, int64_t& out) {
  if (!value.is<const char*>()) return false;
  const JsonString text = value.as<JsonString>();
  const char* end = text.c_str() + text.size();
  const auto result = std::from_chars(text.c_str(), end, out);
  return result.ec == std::errc() && result.ptr == end;
}

template <size_t N>
bool readText(JsonVariantConst value, char (&out)[N]) {
  if (!value.is<const char*>()) return false;
  const JsonString text = value.as<JsonString>();
  if (text.size() == 0 || text.size() >= N || std::strlen(text.c_str()) != text.size()) return false;
  std::memcpy(out, text.c_str(), text.size() + 1);
  return true;
}

bool readStatus(JsonVariantConst season, MarketStatus& out) {
  if (season.isNull()) {
    out = MarketStatus::None;
    return true;
  }
  const char* status = season["status"].as<const char*>();
  if (status == nullptr) return false;
  if (std::strcmp(status, "open") == 0) out = MarketStatus::Open;
  else if (std::strcmp(status, "closed") == 0) out = MarketStatus::Closed;
  else if (std::strcmp(status, "halted") == 0) out = MarketStatus::Halted;
  else if (std::strcmp(status, "pending") == 0) out = MarketStatus::Pending;
  else if (std::strcmp(status, "none") == 0) out = MarketStatus::None;
  else out = MarketStatus::Unknown;
  return true;
}

// `out` starts zeroed.
bool readWallet(JsonVariantConst wallet, Wallet& out) {
  if (!readStatus(wallet["season"], out.status)) return false;

  const JsonVariantConst player = wallet["player"];
  if (!player["in_season"].is<bool>()) return false;
  out.inSeason = player["in_season"].as<bool>();
  if (out.inSeason && !(readInt(player["cash"], out.cash) && readInt(player["net_worth"], out.netWorth) &&
                        readInt(player["pct_return_bps"], out.returnBps))) {
    return false;
  }

  const JsonArrayConst tickers = wallet["tickers"].as<JsonArrayConst>();
  if (tickers.isNull()) return false;
  for (JsonVariantConst from : tickers) {
    if (out.tickerCount == kMaxTickers) return false;
    Ticker& to = out.tickers[out.tickerCount++];
    if (!readText(from["id"], to.id) || !readText(from["symbol"], to.symbol) ||
        !readInt(from["price_e8"], to.priceE4) || !readInt(from["change_bps"], to.changeBps)) {
      return false;
    }
    to.paused = !from["paused_until"].isNull();  // the server sends null once the pause is over
  }

  const JsonArrayConst holdings = wallet["holdings"].as<JsonArrayConst>();
  if (holdings.isNull()) return false;
  for (JsonVariantConst from : holdings) {
    const char* id = from["ticker_id"].as<const char*>();
    if (id == nullptr) return false;
    for (size_t i = 0; i < out.tickerCount; i++) {
      Ticker& to = out.tickers[i];
      if (std::strcmp(to.id, id) != 0) continue;
      if (!readInt(from["coins"], to.heldCoins) || !readInt(from["liquidation_value"], to.heldValue)) return false;
      break;
    }
  }
  return true;
}

// Writes value / 10^decimals. Drops trailing zeros when `trim` is set.
void formatFixed(int64_t value, int decimals, bool trim, const char* positiveSign, const char* suffix, char* out,
                 size_t size) {
  if (size == 0) return;
  out[0] = '\0';

  // Negating INT64_MIN as signed would overflow.
  uint64_t rest = value < 0 ? 0 - static_cast<uint64_t>(value) : static_cast<uint64_t>(value);
  char text[40];  // the longest result is 28 characters
  char* at = text + sizeof(text) - 1;
  *at = '\0';
  at -= std::strlen(suffix);
  std::memcpy(at, suffix, std::strlen(suffix));

  bool fraction = false;
  for (int i = 0; i < decimals; i++, rest /= 10) {
    if (trim && !fraction && rest % 10 == 0) continue;
    fraction = true;
    *--at = static_cast<char>('0' + rest % 10);
  }
  if (fraction) *--at = '.';

  int digits = 0;
  do {
    if (digits > 0 && digits % 3 == 0) *--at = ',';
    *--at = static_cast<char>('0' + rest % 10);
    rest /= 10;
    digits++;
  } while (rest > 0);

  if (value < 0) *--at = '-';
  if (value > 0 && positiveSign[0] != '\0') *--at = positiveSign[0];

  // A cut-off number would read as a different amount, so a buffer that is too small gets nothing.
  const size_t length = std::strlen(at);
  if (length < size) std::memcpy(out, at, length + 1);
}

}  // namespace

bool parseWallet(const char* json, size_t length, Wallet& out) {
  if (json == nullptr) return false;

  // Keep only the fields used here, to save memory on the ESP32.
  JsonDocument filter;
  filter["ok"] = true;
  filter["wallet"]["season"]["status"] = true;
  for (const char* key : {"in_season", "cash", "net_worth", "pct_return_bps"}) filter["wallet"]["player"][key] = true;
  for (const char* key : {"id", "symbol", "price_e8", "change_bps", "paused_until"}) {
    filter["wallet"]["tickers"][0][key] = true;
  }
  for (const char* key : {"ticker_id", "coins", "liquidation_value"}) filter["wallet"]["holdings"][0][key] = true;
  if (filter.overflowed()) return false;  // out of memory: an incomplete filter would hide a pause

  JsonDocument doc;
  if (deserializeJson(doc, json, length, DeserializationOption::Filter(filter))) return false;
  if (!doc["ok"].is<bool>() || !doc["ok"].as<bool>()) return false;

  // On the heap: a Wallet is over 4 KB, too much for a task stack.
  std::unique_ptr<Wallet> next(new (std::nothrow) Wallet{});
  if (!next || !readWallet(doc["wallet"], *next)) return false;
  out = *next;
  return true;
}

Screen chooseScreen(const AppState& state, uint32_t nowMs) {
  switch (state.link) {
    case Link::SetupNeeded: return Screen::Setup;
    case Link::WifiConnecting:
    case Link::Loading: return Screen::Connecting;
    case Link::WifiLost: return Screen::WifiLost;
    case Link::KeyRefused: return Screen::KeyRefused;
    case Link::AccountRefused: return Screen::AccountRefused;
    case Link::Live:
    case Link::Unavailable: break;
  }
  // Unsigned subtraction stays correct when millis() wraps after 49 days.
  if (!state.hasWallet || nowMs - state.walletAtMs >= kStaleMs) return Screen::Unavailable;
  // First, because between seasons nobody is in one: that is not a problem with the account.
  if (state.wallet.status != MarketStatus::Open) return Screen::MarketClosed;
  if (!state.wallet.inSeason) return Screen::NotInSeason;
  return Screen::Ticker;
}

size_t findTicker(const Wallet& wallet, const char* id) {
  for (size_t i = 0; i < wallet.tickerCount; i++) {
    if (std::strcmp(wallet.tickers[i].id, id) == 0) return i;
  }
  return 0;
}

void formatCash(int64_t hundredths, char* out, size_t size) { formatFixed(hundredths, 2, false, "", "", out, size); }
void formatPrice(int64_t e4, char* out, size_t size) { formatFixed(e4, 4, false, "", "", out, size); }
void formatCoins(int64_t millionths, char* out, size_t size) { formatFixed(millionths, 6, true, "", "", out, size); }
void formatPercent(int64_t bps, char* out, size_t size) { formatFixed(bps, 2, false, "+", "%", out, size); }

}  // namespace xtal
