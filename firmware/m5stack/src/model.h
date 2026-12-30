// Shared types for the XTAL M5Stack viewer. No Arduino includes: this file and model.cpp also build on a computer
// for the native tests. Money stays in the API's integer units (docs/backend-contract.md); never use float for it.
#pragma once

#include <cstddef>
#include <cstdint>

namespace xtal {

constexpr size_t kMaxTickers = 50;  // the most a season may have (xtal_private.launch_season_ready)

enum class MarketStatus : uint8_t { Open, Closed, Halted, Pending, None, Unknown };

struct Ticker {
  char id[21];        // changes every season
  char symbol[16];
  int64_t priceE4;    // the API's price_e8: XT per coin x 10^4
  int64_t changeBps;  // since the season opened
  int64_t heldCoins;  // millionths of a coin, 0 when none are held
  int64_t heldValue;  // hundredths of XT after fees, 0 when none are held
  bool paused;
};

struct Wallet {
  MarketStatus status;
  bool inSeason;
  int64_t cash;       // hundredths of XT
  int64_t netWorth;   // hundredths of XT
  int64_t returnBps;
  Ticker tickers[kMaxTickers];
  size_t tickerCount;
};

// What the last request told us. Only the network task sets it.
enum class Link : uint8_t {
  SetupNeeded,    // secrets.h is missing or still holds the example values
  WifiConnecting, // never connected since power-on
  WifiLost,
  Loading,        // Wi-Fi is up, no answer from XTAL yet
  Live,
  KeyRefused,     // 401: revoked or wrong key (XTAL also answers this when its database is down)
  AccountRefused, // 403: suspended, or not a player
  Unavailable,    // no usable answer: timeout, TLS failure, 5xx, malformed body
};

struct AppState {
  Link link;
  bool hasWallet;       // wallet holds the last good answer, which may be old
  uint32_t walletAtMs;  // millis() of that answer
  Wallet wallet;
};

enum class Screen : uint8_t { Setup, Connecting, WifiLost, KeyRefused, AccountRefused, Unavailable, NotInSeason, MarketClosed, Ticker };

// Parses a GET /api/agent/wallet body. On false, `out` is unchanged.
bool parseWallet(const char* json, size_t length, Wallet& out);

// Which screen to draw. Old prices are never shown as live: see kStaleMs.
constexpr uint32_t kStaleMs = 30000;
Screen chooseScreen(const AppState& state, uint32_t nowMs);

// Index of the ticker with this id, or 0 when it is gone (for example after the weekly reset).
size_t findTicker(const Wallet& wallet, const char* id);

// Exact integer formatting, always NUL-terminated. Values are truncated toward zero, never rounded up.
void formatCash(int64_t hundredths, char* out, size_t size);  // 123456 -> "1,234.56"
void formatPrice(int64_t e4, char* out, size_t size);         // 75012 -> "7.5012"
void formatCoins(int64_t millionths, char* out, size_t size); // 1230000 -> "1.23"
void formatPercent(int64_t bps, char* out, size_t size);      // -125 -> "-1.25%", 125 -> "+1.25%"

}  // namespace xtal
