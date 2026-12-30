#include "extras.h"

#include <ArduinoJson.h>

#include <algorithm>
#include <cstdio>
#include <cstring>
#include <memory>
#include <new>

namespace xtal {
namespace {

constexpr uint32_t kMoveWindowMs = 60000;
constexpr int32_t kMovingBps = 400;
constexpr int32_t kWildBps = 800;

int heat(Mood mood) { return mood == Mood::Calm ? 0 : mood == Mood::Up || mood == Mood::Down ? 1 : 2; }

// Printable ASCII that fits: the screen's font has nothing else.
template <size_t N>
bool readPlain(JsonVariantConst value, char (&out)[N]) {
  if (!value.is<const char*>()) return false;
  const JsonString text = value.as<JsonString>();
  if (text.size() == 0 || text.size() >= N) return false;
  for (size_t i = 0; i < text.size(); i++) {
    if (text.c_str()[i] < 0x20 || text.c_str()[i] > 0x7E) return false;
  }
  std::memcpy(out, text.c_str(), text.size() + 1);
  return true;
}

bool readOk(JsonDocument& doc, const char* json, size_t length) {
  return json != nullptr && !deserializeJson(doc, json, length) && doc["ok"].is<bool>() && doc["ok"].as<bool>();
}

// Copies `line` with its blanks filled. A result that is too long is cut short.
void fill(const char* line, const char* symbol, int percent, char* out, size_t size) {
  size_t at = 0;
  while (*line != '\0' && at + 1 < size) {
    int wrote = 1;
    if (std::strncmp(line, "$SYM", 4) == 0) {
      wrote = std::snprintf(out + at, size - at, "$%s", symbol);
      line += 4;
    } else if (std::strncmp(line, "{pct}", 5) == 0) {
      wrote = std::snprintf(out + at, size - at, "%d%%", percent);
      line += 5;
    } else {
      out[at] = *line++;
    }
    at = std::min(at + wrote, size - 1);
  }
  out[at] = '\0';
}

}  // namespace

Mood moodFor(int32_t bps) {
  if (bps >= kWildBps) return Mood::Moon;
  if (bps >= kMovingBps) return Mood::Up;
  if (bps <= -kWildBps) return Mood::Crash;
  if (bps <= -kMovingBps) return Mood::Down;
  return Mood::Calm;
}

bool parseQuestions(const char* json, size_t length, Questions& out) {
  JsonDocument doc;
  if (!readOk(doc, json, length)) return false;
  std::unique_ptr<Questions> next(new (std::nothrow) Questions{});
  if (!next) return false;
  for (JsonVariantConst from : doc["questions"].as<JsonArrayConst>()) {
    if (next->count == kMaxQuestions) break;
    Question& to = next->items[next->count];
    if (!readPlain(from["id"], to.id) || !readPlain(from["text"], to.text)) return false;
    if (to.id[std::strspn(to.id, "abcdefghijklmnopqrstuvwxyz")] != '\0') return false;
    next->count++;
  }
  if (next->count == 0) return false;
  out = *next;
  return true;
}

bool parseAnswer(const char* json, size_t length, char (&out)[kAnswerSize]) {
  JsonDocument doc;
  return readOk(doc, json, length) && readPlain(doc["answer"], out);
}

bool parseChatter(const char* json, size_t length, ChatterLines& out) {
  JsonDocument doc;
  if (!readOk(doc, json, length)) return false;
  std::unique_ptr<ChatterLines> next(new (std::nothrow) ChatterLines{});  // over 6 KB, too much for a task stack
  if (!next) return false;
  constexpr const char* kNames[] = {"calm", "up", "moon", "down", "crash"};
  for (size_t mood = 0; mood < 5; mood++) {
    const size_t before = next->count;
    const JsonArrayConst list = doc["lines"][kNames[mood]];
    for (JsonVariantConst from : list) {
      if (next->count == kMaxLines) break;
      ChatterLines::Line& to = next->lines[next->count];
      if (!readPlain(from, to.text)) continue;
      to.mood = static_cast<Mood>(mood);
      next->count++;
    }
    if (next->count == before) return false;  // every mood needs something to say
  }
  for (JsonVariantConst from : doc["handles"].as<JsonArrayConst>()) {
    if (next->handleCount == kMaxHandles) break;
    if (readPlain(from, next->handles[next->handleCount])) next->handleCount++;
  }
  if (next->handleCount == 0) return false;
  out = *next;
  return true;
}

void Chatter::watch(const Wallet& wallet, uint32_t atMs) {
  bool same = wallet.tickerCount == tickers_;
  for (size_t i = 0; same && i < tickers_; i++) same = std::strcmp(ids_[i], wallet.tickers[i].id) == 0;
  if (!same) {  // a new season or a new coin: old prices and posts are about something else
    samples_ = count_ = 0;
    tickers_ = wallet.tickerCount;
    for (size_t i = 0; i < tickers_; i++) {
      std::memcpy(ids_[i], wallet.tickers[i].id, sizeof(ids_[i]));
      std::memcpy(symbols_[i], wallet.tickers[i].symbol, sizeof(symbols_[i]));
    }
  }
  // Forget what is over a minute old, so a price from before a lost connection never reads as a sudden jump.
  size_t drop = 0;
  while (drop < samples_ && (atMs - times_[drop] > kMoveWindowMs || samples_ - drop == kSamples)) drop++;
  samples_ -= drop;
  std::memmove(times_, times_ + drop, samples_ * sizeof(times_[0]));
  std::memmove(prices_, prices_ + drop, samples_ * sizeof(prices_[0]));
  times_[samples_] = atMs;
  for (size_t i = 0; i < tickers_; i++) prices_[samples_][i] = wallet.tickers[i].priceE4;
  samples_++;
}

int32_t Chatter::recentBps(size_t ticker) const {
  if (samples_ < 2 || ticker >= tickers_) return 0;
  const double from = static_cast<double>(prices_[0][ticker]);
  const double to = static_cast<double>(prices_[samples_ - 1][ticker]);
  return from > 0 ? static_cast<int32_t>(std::clamp((to - from) * 10000 / from, -1e6, 1e6)) : 0;
}

uint32_t Chatter::pace() const {
  int hottest = 0;
  for (size_t i = 0; i < tickers_; i++) hottest = std::max(hottest, heat(moodFor(recentBps(i))));
  constexpr uint32_t kBase[] = {5000, 2600, 1500};  // slower than the site when wild: only a few posts fit here
  return kBase[hottest];
}

bool Chatter::add(const ChatterLines& lines, Random random) {
  if (tickers_ == 0 || lines.count == 0 || lines.handleCount == 0) return false;
  constexpr uint32_t kWeight[] = {1, 4, 14};
  uint32_t total = 0;
  for (size_t i = 0; i < tickers_; i++) total += kWeight[heat(moodFor(recentBps(i)))];
  size_t coin = 0;
  for (uint32_t at = random() % total; coin + 1 < tickers_; coin++) {
    const uint32_t weight = kWeight[heat(moodFor(recentBps(coin)))];
    if (at < weight) break;
    at -= weight;
  }

  const int32_t bps = recentBps(coin);
  Post next{};
  next.mood = moodFor(bps);
  size_t choices = 0;
  for (size_t i = 0; i < lines.count; i++) choices += lines.lines[i].mood == next.mood;
  if (choices == 0) return false;
  const auto onScreen = [&](auto field, const char* value) {
    for (size_t i = 0; i < count_; i++) {
      if (std::strcmp(posts_[i].*field, value) == 0) return true;
    }
    return false;
  };
  for (int tries = 0; tries < 8; tries++) {  // look for a line and a name that are not on screen
    size_t pick = random() % choices, i = 0;
    while (lines.lines[i].mood != next.mood || pick-- > 0) i++;
    fill(lines.lines[i].text, symbols_[coin], std::max<int32_t>(1, (std::abs(bps) + 50) / 100), next.text, sizeof(next.text));
    if (!onScreen(&Post::text, next.text)) break;
  }
  for (int tries = 0; tries < 8; tries++) {
    std::memcpy(next.handle, lines.handles[random() % lines.handleCount], sizeof(next.handle));
    if (!onScreen(&Post::handle, next.handle)) break;
  }
  count_ = std::min(count_ + 1, kPosts);
  std::memmove(posts_ + 1, posts_, (count_ - 1) * sizeof(Post));
  posts_[0] = next;
  return true;
}

void Chatter::step(const ChatterLines& lines, uint32_t nowMs, Random random) {
  const uint32_t average = pace();
  const uint32_t wait = average * (60 + random() % 81) / 100;
  if (count_ == 0) {
    while (count_ < kPosts && add(lines, random)) {}
    dueAtMs_ = nowMs + wait;
    return;
  }
  // When a coin takes off, do not sit out the rest of a slow, calm wait.
  if (static_cast<int32_t>(dueAtMs_ - nowMs) > static_cast<int32_t>(average * 140 / 100)) dueAtMs_ = nowMs + wait;
  if (static_cast<int32_t>(nowMs - dueAtMs_) < 0) return;
  add(lines, random);
  dueAtMs_ = nowMs + wait;
}

}  // namespace xtal
