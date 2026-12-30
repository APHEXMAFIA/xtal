// The two pages beside the prices: ready-made questions for Claude, and the made-up chatter feed. No Arduino includes,
// like model.h, so the native tests can build it.
#pragma once

#include "model.h"

namespace xtal {

enum class Page : uint8_t { Prices, Ask, Answer, Chatter };

constexpr size_t kMaxQuestions = 24;
constexpr size_t kAnswerSize = 256;

struct Question {
  char id[16];    // only a to z: it is put into a request
  char text[48];
};
struct Questions {
  Question items[kMaxQuestions];
  size_t count;
};

enum class AskState : uint8_t { Idle, Waiting, Answered, DailyLimit, Failed };
struct Answer {
  AskState state;
  char text[kAnswerSize];
};

enum class Mood : uint8_t { Calm, Up, Moon, Down, Crash };

// Lines to make posts from, with $SYM and {pct} still blank.
constexpr size_t kMaxLines = 56;
constexpr size_t kMaxHandles = 24;
struct ChatterLines {
  struct Line {
    Mood mood;
    char text[112];
  } lines[kMaxLines];
  size_t count;
  char handles[kMaxHandles][21];
  size_t handleCount;
};

// On false, `out` is unchanged.
bool parseQuestions(const char* json, size_t length, Questions& out);
bool parseAnswer(const char* json, size_t length, char (&out)[kAnswerSize]);
bool parseChatter(const char* json, size_t length, ChatterLines& out);

// What the network task has fetched for the two pages.
struct Extras {
  Questions questions;   // count is 0 until they arrive
  bool questionsFailed;  // the last try failed and there is nothing to show
  Answer answer;
  bool chatterFailed;
};

struct Post {
  Mood mood;
  char handle[21];
  char text[160];
};

// The feed, with the same rules as the site's (lib/chatter.ts): a coin's mood is its move over the last minute, moving
// coins get most of the posts, and the hottest coin sets the pace.
class Chatter {
 public:
  static constexpr size_t kPosts = 6;
  using Random = uint32_t (*)();

  // Call with each new wallet, also while the feed is not on screen.
  void watch(const Wallet& wallet, uint32_t atMs);
  // Adds a post when one is due. The first call fills the feed.
  void step(const ChatterLines& lines, uint32_t nowMs, Random random);

  size_t count() const { return count_; }
  const Post& post(size_t i) const { return posts_[i]; }  // 0 is the newest
  int32_t recentBps(size_t ticker) const;

 private:
  bool add(const ChatterLines& lines, Random random);
  uint32_t pace() const;  // average milliseconds between posts

  static constexpr size_t kSamples = 14;  // a minute of prices, one every 5 seconds
  uint32_t times_[kSamples] = {};
  float prices_[kSamples][kMaxTickers] = {};  // only for the mood, never shown as money
  size_t samples_ = 0;  // oldest first
  char ids_[kMaxTickers][sizeof(Ticker::id)] = {};
  char symbols_[kMaxTickers][sizeof(Ticker::symbol)] = {};
  size_t tickers_ = 0;
  Post posts_[kPosts] = {};
  size_t count_ = 0;
  uint32_t dueAtMs_ = 0;
};

Mood moodFor(int32_t bps);

}  // namespace xtal
