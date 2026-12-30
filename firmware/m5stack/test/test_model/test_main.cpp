// Run on the computer: pio test -e native
#include <unity.h>

#include <cstring>
#include <string>

#include "../../src/model.h"

using namespace xtal;

void setUp() {}
void tearDown() {}

namespace {

const std::string kBody =
    R"({"ok":true,"key_label":"M5Stack","can_trade":false,"max_trade_cash":null,"wallet":{)"
    R"("server_time":"2026-12-29T20:00:00.123456+00:00","version":"123456",)"
    R"("season":{"id":"12","starts_at":"a","ends_at":"b","status":"open"},)"
    R"("rules":{"fee_bps":"100","min_trade_cash":"100","max_trade_pct_bps":"500","max_trade_floor_cash":"5000"},)"
    R"("player":{"username":"u","display_name":"U","in_season":true,"cash":"5000","start_cash":"5000",)"
    R"("net_worth":"5123","pct_return_bps":"246","rank":"3","last_receipt_id":null},)"
    R"("tickers":[{"id":"44","symbol":"VORT","name":"Vortex","pool_cash":"150000","pool_coins":"200000000",)"
    R"("price_e8":"75000","seed_cash":"150000","seed_coins":"200000000","change_bps":"-125",)"
    R"("max_trade_cash":"7500","paused_until":null},)"
    R"({"id":"45","symbol":"LOSI","name":"Losi","price_e8":"9","change_bps":"0",)"
    R"("paused_until":"2026-12-29T20:01:00+00:00"}],)"
    R"("holdings":[{"ticker_id":"44","coins":"1230000","liquidation_value":"913","sellable_at":null},)"
    R"({"ticker_id":"45","coins":"7000000","liquidation_value":"21","sellable_at":null},)"
    R"({"ticker_id":"99","coins":"8","liquidation_value":"8","sellable_at":null}]}})";

std::string with(const std::string& from, const std::string& to) {
  std::string body = kBody;
  const size_t at = body.find(from);
  TEST_ASSERT_TRUE_MESSAGE(at != std::string::npos, from.c_str());
  return body.replace(at, from.size(), to);
}

bool parse(const std::string& body, Wallet& out) { return parseWallet(body.data(), body.size(), out); }

void assertRejected(const std::string& body) {
  static Wallet out, before;
  std::memset(static_cast<void*>(&out), 0x5A, sizeof(out));
  std::memset(static_cast<void*>(&before), 0x5A, sizeof(before));
  TEST_ASSERT_FALSE_MESSAGE(parse(body, out), body.c_str());
  TEST_ASSERT_EQUAL_MEMORY(&before, &out, sizeof(out));
}

std::string bodyWithTickers(int count) {
  std::string list;
  for (int i = 0; i < count; i++) {
    if (i > 0) list += ',';
    list += R"({"id":")" + std::to_string(100 + i) + R"(","symbol":"AB","price_e8":"1","change_bps":"0","paused_until":null})";
  }
  return R"({"ok":true,"wallet":{"season":{"status":"open"},"player":{"in_season":false},"tickers":[)" + list +
         R"(],"holdings":[]}})";
}

void test_parse_full_body() {
  Wallet w{};
  TEST_ASSERT_TRUE(parse(kBody, w));
  TEST_ASSERT_TRUE(w.status == MarketStatus::Open);
  TEST_ASSERT_TRUE(w.inSeason);
  TEST_ASSERT_EQUAL_INT64(5000, w.cash);
  TEST_ASSERT_EQUAL_INT64(5123, w.netWorth);
  TEST_ASSERT_EQUAL_INT64(246, w.returnBps);
  TEST_ASSERT_EQUAL(2, w.tickerCount);
  TEST_ASSERT_EQUAL_STRING("44", w.tickers[0].id);
  TEST_ASSERT_EQUAL_STRING("VORT", w.tickers[0].symbol);
  TEST_ASSERT_EQUAL_INT64(75000, w.tickers[0].priceE4);
  TEST_ASSERT_EQUAL_INT64(-125, w.tickers[0].changeBps);
  TEST_ASSERT_EQUAL_INT64(1230000, w.tickers[0].heldCoins);
  TEST_ASSERT_EQUAL_INT64(913, w.tickers[0].heldValue);
  TEST_ASSERT_FALSE(w.tickers[0].paused);
  TEST_ASSERT_EQUAL_INT64(7000000, w.tickers[1].heldCoins);
  TEST_ASSERT_EQUAL_INT64(21, w.tickers[1].heldValue);
  TEST_ASSERT_TRUE(w.tickers[1].paused);
}

void test_parse_clears_old_values() {
  Wallet w{};
  TEST_ASSERT_TRUE(parse(kBody, w));
  TEST_ASSERT_TRUE(parse(bodyWithTickers(1), w));
  TEST_ASSERT_EQUAL(1, w.tickerCount);
  TEST_ASSERT_EQUAL_INT64(0, w.cash);
  TEST_ASSERT_EQUAL_INT64(0, w.tickers[0].heldCoins);
}

void test_parse_not_in_season() {
  std::string body = with(R"("in_season":true,"cash":"5000","start_cash":"5000","net_worth":"5123","pct_return_bps":"246","rank":"3")",
                          R"("in_season":false,"cash":null,"start_cash":null,"net_worth":null,"pct_return_bps":null,"rank":null)");
  Wallet w{};
  TEST_ASSERT_TRUE(parse(body, w));
  TEST_ASSERT_FALSE(w.inSeason);
  TEST_ASSERT_EQUAL_INT64(0, w.cash);
}

void test_parse_season_status() {
  const struct { const char* season; MarketStatus status; } cases[] = {
      {R"("season":{"status":"closed"})", MarketStatus::Closed},
      {R"("season":{"status":"halted"})", MarketStatus::Halted},
      {R"("season":{"status":"pending"})", MarketStatus::Pending},
      {R"("season":{"status":"none"})", MarketStatus::None},
      {R"("season":{"status":"later"})", MarketStatus::Unknown},
      {R"("season":null)", MarketStatus::None},
      {R"("no_season":1)", MarketStatus::None},
  };
  for (const auto& c : cases) {
    Wallet w{};
    TEST_ASSERT_TRUE_MESSAGE(parse(with(R"("season":{"id":"12","starts_at":"a","ends_at":"b","status":"open"})", c.season), w), c.season);
    TEST_ASSERT_TRUE_MESSAGE(w.status == c.status, c.season);
  }
}

void test_parse_int64_limits() {
  Wallet w{};
  TEST_ASSERT_TRUE(parse(with(R"("cash":"5000")", R"("cash":"9223372036854775807")"), w));
  TEST_ASSERT_EQUAL_INT64(INT64_MAX, w.cash);
  TEST_ASSERT_TRUE(parse(with(R"("cash":"5000")", R"("cash":"-9223372036854775808")"), w));
  TEST_ASSERT_EQUAL_INT64(INT64_MIN, w.cash);
}

void test_parse_rejects_bad_numbers() {
  for (const char* bad : {R"("9223372036854775808")", R"("-9223372036854775809")", R"("")", R"("-")", R"("+5")",
                          R"(" 5")", R"("5 ")", R"("5.0")", R"("5e3")", R"("0x5")", R"("5\u0000")", "null", "5000",
                          "50.5", "true", "[]", "{}"}) {
    assertRejected(with(R"("cash":"5000")", std::string(R"("cash":)") + bad));
    assertRejected(with(R"("price_e8":"75000")", std::string(R"("price_e8":)") + bad));
    assertRejected(with(R"("coins":"1230000")", std::string(R"("coins":)") + bad));
  }
  assertRejected(with(R"("net_worth":"5123")", R"("net_worth":null)"));
  assertRejected(with(R"("pct_return_bps":"246")", R"("pct_return_bps":null)"));
  assertRejected(with(R"("change_bps":"-125",)", ""));
  assertRejected(with(R"("liquidation_value":"913")", R"("liquidation_value":null)"));
}

void test_parse_rejects_wrong_shapes() {
  assertRejected("");
  assertRejected("null");
  assertRejected("[]");
  assertRejected("<html>502</html>");
  assertRejected(R"({"ok":false,"code":"NOT_A_PLAYER"})");
  assertRejected(R"({"ok":true})");
  assertRejected(R"({"ok":true,"wallet":null})");
  assertRejected(with(R"("ok":true)", R"("ok":false)"));
  assertRejected(with(R"("ok":true)", R"("ok":"true")"));
  assertRejected(with(R"("in_season":true)", R"("in_season":"true")"));
  assertRejected(with(R"("in_season":true)", R"("in_season":null)"));
  assertRejected(with(R"("status":"open")", R"("status":7)"));
  assertRejected(with(R"("tickers":)", R"("tickers":null,"x":)"));
  assertRejected(with(R"("tickers":)", R"("tickers":{},"x":)"));
  assertRejected(with(R"("tickers":[)", R"("tickers":[null,)"));
  assertRejected(with(R"("holdings":)", R"("holdings":null,"x":)"));
  assertRejected(with(R"("ticker_id":"44")", R"("ticker_id":44)"));
  assertRejected(with(R"("id":"44")", R"("id":44)"));
  assertRejected(with(R"("id":"44")", R"("id":"123456789012345678901")"));
  assertRejected(with(R"("symbol":"VORT")", R"("symbol":null)"));
  assertRejected(with(R"("symbol":"VORT")", R"("symbol":"")"));
  assertRejected(with(R"("symbol":"VORT")", R"("symbol":"ABCDEFGHIJKLMNOP")"));
  static Wallet w;
  TEST_ASSERT_FALSE(parseWallet(nullptr, 0, w));
}

void test_parse_rejects_every_truncation() {
  for (size_t length = 0; length < kBody.size(); length++) assertRejected(kBody.substr(0, length));
}

void test_parse_ticker_count_limit() {
  static Wallet w;
  TEST_ASSERT_TRUE(parse(bodyWithTickers(0), w));
  TEST_ASSERT_EQUAL(0, w.tickerCount);
  TEST_ASSERT_TRUE(parse(bodyWithTickers(50), w));
  TEST_ASSERT_EQUAL(50, w.tickerCount);
  TEST_ASSERT_EQUAL_STRING("149", w.tickers[49].id);
  assertRejected(bodyWithTickers(51));
}

void test_choose_screen() {
  static AppState s;
  s.hasWallet = true;
  s.walletAtMs = 1000;
  s.wallet.inSeason = true;
  s.wallet.status = MarketStatus::Open;
  const auto screen = [&](Link link, uint32_t now) {
    s.link = link;
    return chooseScreen(s, now);
  };

  // These win even over a fresh wallet.
  TEST_ASSERT_TRUE(screen(Link::SetupNeeded, 1000) == Screen::Setup);
  TEST_ASSERT_TRUE(screen(Link::WifiConnecting, 1000) == Screen::Connecting);
  TEST_ASSERT_TRUE(screen(Link::Loading, 1000) == Screen::Connecting);
  TEST_ASSERT_TRUE(screen(Link::WifiLost, 1000) == Screen::WifiLost);
  TEST_ASSERT_TRUE(screen(Link::KeyRefused, 1000) == Screen::KeyRefused);
  TEST_ASSERT_TRUE(screen(Link::AccountRefused, 1000) == Screen::AccountRefused);

  for (Link link : {Link::Live, Link::Unavailable}) {
    s.walletAtMs = 1000;
    TEST_ASSERT_TRUE(screen(link, 1000) == Screen::Ticker);
    TEST_ASSERT_TRUE(screen(link, 1000 + kStaleMs - 1) == Screen::Ticker);
    TEST_ASSERT_TRUE(screen(link, 1000 + kStaleMs) == Screen::Unavailable);

    // millis() wrapped between the answer and now.
    s.walletAtMs = UINT32_MAX - 99;
    TEST_ASSERT_TRUE(screen(link, kStaleMs - 101) == Screen::Ticker);
    TEST_ASSERT_TRUE(screen(link, kStaleMs - 100) == Screen::Unavailable);

    s.hasWallet = false;
    TEST_ASSERT_TRUE(screen(link, s.walletAtMs) == Screen::Unavailable);
    s.hasWallet = true;
  }

  s.walletAtMs = 0;
  for (MarketStatus status : {MarketStatus::Closed, MarketStatus::Halted, MarketStatus::Pending, MarketStatus::None,
                              MarketStatus::Unknown}) {
    s.wallet.status = status;
    s.wallet.inSeason = true;
    TEST_ASSERT_TRUE(screen(Link::Live, 0) == Screen::MarketClosed);
    s.wallet.inSeason = false;
    TEST_ASSERT_TRUE(screen(Link::Live, 0) == Screen::MarketClosed);
  }
  s.wallet.status = MarketStatus::Open;
  TEST_ASSERT_TRUE(screen(Link::Live, 0) == Screen::NotInSeason);
  TEST_ASSERT_TRUE(screen(Link::Live, kStaleMs) == Screen::Unavailable);
}

void test_find_ticker() {
  static Wallet w;
  TEST_ASSERT_TRUE(parse(kBody, w));
  TEST_ASSERT_EQUAL(1, findTicker(w, "45"));
  TEST_ASSERT_EQUAL(0, findTicker(w, "44"));
  TEST_ASSERT_EQUAL(0, findTicker(w, "4"));
  TEST_ASSERT_EQUAL(0, findTicker(w, ""));
  w.tickerCount = 0;
  TEST_ASSERT_EQUAL(0, findTicker(w, "45"));
}

using Format = void (*)(int64_t, char*, size_t);

void check(Format format, int64_t value, const char* expected) {
  char out[32];
  format(value, out, sizeof(out));
  TEST_ASSERT_EQUAL_STRING(expected, out);
}

void test_formats() {
  check(formatCash, 0, "0.00");
  check(formatCash, 5, "0.05");
  check(formatCash, -5, "-0.05");
  check(formatCash, 99999, "999.99");
  check(formatCash, 123456, "1,234.56");
  check(formatCash, 100000000, "1,000,000.00");
  check(formatCash, INT64_MAX, "92,233,720,368,547,758.07");
  check(formatCash, INT64_MIN, "-92,233,720,368,547,758.08");

  check(formatPrice, 75012, "7.5012");
  check(formatPrice, 9, "0.0009");
  check(formatPrice, 10000, "1.0000");
  check(formatPrice, INT64_MAX, "922,337,203,685,477.5807");
  check(formatPrice, INT64_MIN, "-922,337,203,685,477.5808");

  check(formatCoins, 0, "0");
  check(formatCoins, 1, "0.000001");
  check(formatCoins, 1230000, "1.23");
  check(formatCoins, 1000000, "1");
  check(formatCoins, 10000000, "10");
  check(formatCoins, 1234000500, "1,234.0005");
  check(formatCoins, INT64_MAX, "9,223,372,036,854.775807");
  check(formatCoins, INT64_MIN, "-9,223,372,036,854.775808");

  check(formatPercent, 0, "0.00%");
  check(formatPercent, 125, "+1.25%");
  check(formatPercent, -125, "-1.25%");
  check(formatPercent, -50, "-0.50%");
  check(formatPercent, -1, "-0.01%");
  check(formatPercent, 1, "+0.01%");
  check(formatPercent, INT64_MAX, "+92,233,720,368,547,758.07%");
  check(formatPercent, INT64_MIN, "-92,233,720,368,547,758.08%");
}

void test_format_small_buffers() {
  for (Format format : {formatCash, formatPrice, formatCoins, formatPercent}) {
    char full[32];
    format(-123456789, full, sizeof(full));
    const size_t length = std::strlen(full);
    for (size_t size = 0; size <= length + 1; size++) {
      char out[33];
      std::memset(out, 'x', sizeof(out));
      format(-123456789, out, size);
      if (size > 0) TEST_ASSERT_EQUAL_STRING(size > length ? full : "", out);
      for (size_t i = size; i < sizeof(out); i++) TEST_ASSERT_EQUAL_CHAR('x', out[i]);
    }
  }
}

}  // namespace

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_parse_full_body);
  RUN_TEST(test_parse_clears_old_values);
  RUN_TEST(test_parse_not_in_season);
  RUN_TEST(test_parse_season_status);
  RUN_TEST(test_parse_int64_limits);
  RUN_TEST(test_parse_rejects_bad_numbers);
  RUN_TEST(test_parse_rejects_wrong_shapes);
  RUN_TEST(test_parse_rejects_every_truncation);
  RUN_TEST(test_parse_ticker_count_limit);
  RUN_TEST(test_choose_screen);
  RUN_TEST(test_find_ticker);
  RUN_TEST(test_formats);
  RUN_TEST(test_format_small_buffers);
  return UNITY_END();
}
