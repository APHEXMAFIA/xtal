// Run on the computer: pio test -e native
#include <unity.h>

#include <cstring>
#include <string>

#include "../../src/extras.h"

using namespace xtal;

void setUp() {}
void tearDown() {}

namespace {

uint32_t seed = 1;
uint32_t roll() { return seed = seed * 1664525u + 1013904223u, seed >> 8; }

std::string chatterBody(const std::string& calm = R"("$SYM is quiet")") {
  return R"({"ok":true,"lines":{"calm":[)" + calm + R"(],"up":["$SYM up {pct}"],"moon":["$SYM moon {pct}"],)" +
         R"("down":["$SYM down {pct}"],"crash":["$SYM crash {pct}"]},"handles":["a","b","c","d","e","f","g","h"]})";
}
ChatterLines linesFrom(const std::string& body) {
  static ChatterLines lines;
  lines = {};
  TEST_ASSERT_TRUE(parseChatter(body.data(), body.size(), lines));
  return lines;
}

Wallet wallet(int64_t first, int64_t second) {
  Wallet w{};
  w.tickerCount = 2;
  std::strcpy(w.tickers[0].id, "1");
  std::strcpy(w.tickers[0].symbol, "VORT");
  std::strcpy(w.tickers[1].id, "2");
  std::strcpy(w.tickers[1].symbol, "LOSI");
  w.tickers[0].priceE4 = first;
  w.tickers[1].priceE4 = second;
  return w;
}

void test_questions() {
  static Questions out;
  const std::string good = R"({"ok":true,"questions":[{"id":"wallet","text":"How am I doing?"},{"id":"up","text":"What's up?"}]})";
  TEST_ASSERT_TRUE(parseQuestions(good.data(), good.size(), out));
  TEST_ASSERT_EQUAL(2, out.count);
  TEST_ASSERT_EQUAL_STRING("up", out.items[1].id);
  for (const std::string bad : {R"({"ok":false,"questions":[{"id":"a","text":"b"}]})", R"({"ok":true,"questions":[]})", R"({"ok":true})", "",
                                R"({"ok":true,"questions":[{"id":"a\"b","text":"b"}]})", R"({"ok":true,"questions":[{"id":"","text":"b"}]})",
                                R"({"ok":true,"questions":[{"id":"a","text":"caf\u00e9"}]})", R"({"ok":true,"questions":[{"id":7,"text":"b"}]})"}) {
    TEST_ASSERT_FALSE_MESSAGE(parseQuestions(bad.data(), bad.size(), out), bad.c_str());
    TEST_ASSERT_EQUAL(2, out.count);
  }
  std::string many = R"({"ok":true,"questions":[)";
  for (int i = 0; i < 40; i++) many += std::string(i ? "," : "") + R"({"id":"a","text":"b"})";
  many += "]}";
  TEST_ASSERT_TRUE(parseQuestions(many.data(), many.size(), out));
  TEST_ASSERT_EQUAL(kMaxQuestions, out.count);
}

void test_answer() {
  char out[kAnswerSize] = "old";
  const auto parse = [&](const std::string& body) { return parseAnswer(body.data(), body.size(), out); };
  TEST_ASSERT_FALSE(parse(R"({"ok":true,"answer":""})"));
  TEST_ASSERT_FALSE(parse(R"({"ok":true,"answer":")" + std::string(kAnswerSize, 'x') + R"("})"));
  TEST_ASSERT_FALSE(parse(R"({"ok":true,"answer":"a\nb"})"));
  TEST_ASSERT_EQUAL_STRING("old", out);
  TEST_ASSERT_TRUE(parse(R"({"ok":true,"answer":"Up 5%.","left":4})"));
  TEST_ASSERT_EQUAL_STRING("Up 5%.", out);
}

void test_chatter_parsing() {
  TEST_ASSERT_EQUAL(5, linesFrom(chatterBody()).count);
  // A line that does not fit the screen is skipped, but every mood must keep at least one.
  TEST_ASSERT_EQUAL(5, linesFrom(chatterBody(R"("$SYM ok","$SYM \u00e9")")).count);
  static ChatterLines out;
  out.count = 3;
  for (const std::string bad : {chatterBody(""), chatterBody(R"("\u00e9")"), std::string("{}"), std::string("[")}) {
    TEST_ASSERT_FALSE(parseChatter(bad.data(), bad.size(), out));
    TEST_ASSERT_EQUAL(3, out.count);
  }
}

void test_moods() {
  TEST_ASSERT_TRUE(moodFor(0) == Mood::Calm && moodFor(399) == Mood::Calm && moodFor(-399) == Mood::Calm);
  TEST_ASSERT_TRUE(moodFor(400) == Mood::Up && moodFor(800) == Mood::Moon);
  TEST_ASSERT_TRUE(moodFor(-400) == Mood::Down && moodFor(-800) == Mood::Crash);
}

void test_last_minute() {
  Chatter chatter;
  uint32_t at = 0xFFFFF000;  // the clock wraps on the way
  chatter.watch(wallet(10000, 10000), at);
  TEST_ASSERT_EQUAL(0, chatter.recentBps(0));
  chatter.watch(wallet(11000, 9000), at += 5000);
  TEST_ASSERT_EQUAL(1000, chatter.recentBps(0));
  TEST_ASSERT_EQUAL(-1000, chatter.recentBps(1));
  for (int i = 0; i < 20; i++) chatter.watch(wallet(11000, 9000), at += 5000);
  TEST_ASSERT_EQUAL(0, chatter.recentBps(0));
  // After a gap, the old price is not a sudden jump.
  chatter.watch(wallet(99000, 9000), at += 90000);
  TEST_ASSERT_EQUAL(0, chatter.recentBps(0));
  TEST_ASSERT_EQUAL(0, chatter.recentBps(7));
}

void test_feed() {
  const ChatterLines lines = linesFrom(chatterBody());
  Chatter chatter;
  chatter.step(lines, 1000, roll);
  TEST_ASSERT_EQUAL_MESSAGE(0, chatter.count(), "no coins yet");
  chatter.watch(wallet(10000, 10000), 1000);
  chatter.step(lines, 1000, roll);
  TEST_ASSERT_EQUAL(Chatter::kPosts, chatter.count());
  for (size_t i = 0; i < chatter.count(); i++) {
    TEST_ASSERT_TRUE(chatter.post(i).mood == Mood::Calm);
    TEST_ASSERT_NULL(std::strstr(chatter.post(i).text, "$SYM"));
  }

  const auto postsIn = [&](uint32_t from, uint32_t ms) {
    int posts = 0;
    for (uint32_t t = from; t < from + ms; t += 20) {
      const Post before = chatter.post(1), top = chatter.post(0);
      chatter.step(lines, t, roll);
      posts += std::memcmp(&before, &chatter.post(1), sizeof(Post)) != 0 || std::memcmp(&top, &chatter.post(0), sizeof(Post)) != 0;
    }
    return posts;
  };
  const int calm = postsIn(1000, 50000);
  chatter.watch(wallet(11200, 10000), 51000);
  const int wild = postsIn(51000, 50000);
  TEST_ASSERT_TRUE_MESSAGE(calm >= 6 && calm <= 14, std::to_string(calm).c_str());
  TEST_ASSERT_TRUE_MESSAGE(wild > calm * 2, std::to_string(wild).c_str());

  int moon = 0;
  for (size_t i = 0; i < chatter.count(); i++) {
    if (chatter.post(i).mood != Mood::Moon) continue;
    TEST_ASSERT_EQUAL_STRING("$VORT moon 12%", chatter.post(i).text);
    moon++;
  }
  TEST_ASSERT_TRUE(moon >= 3);

  Wallet other = wallet(1, 1);  // a new season
  std::strcpy(other.tickers[0].id, "9");
  chatter.watch(other, 102000);
  TEST_ASSERT_EQUAL(0, chatter.count());
}

void test_quick_after_calm() {
  const ChatterLines lines = linesFrom(chatterBody());
  Chatter chatter;
  chatter.watch(wallet(10000, 10000), 0);
  chatter.step(lines, 0, [] { return 80u; });  // the longest calm wait, 7 seconds
  chatter.watch(wallet(11200, 10000), 100);
  const Post before = chatter.post(0);
  uint32_t t = 100;
  for (; t < 7000 && std::memcmp(&before, &chatter.post(0), sizeof(Post)) == 0; t += 20) chatter.step(lines, t, roll);
  TEST_ASSERT_TRUE_MESSAGE(t < 2400, std::to_string(t).c_str());
}

void test_long_line() {
  const ChatterLines lines = linesFrom(chatterBody("\"" + std::string(26 * 4, 'x') + "$SYM\"") );
  Chatter chatter;
  Wallet w = wallet(1, 1);
  std::strcpy(w.tickers[0].symbol, "ABCDEFGHIJKLMNO");
  chatter.watch(w, 0);
  chatter.step(lines, 0, roll);
  for (size_t i = 0; i < chatter.count(); i++) TEST_ASSERT_TRUE(std::strlen(chatter.post(i).text) < sizeof(Post::text));
}

}  // namespace

int main() {
  UNITY_BEGIN();
  RUN_TEST(test_questions);
  RUN_TEST(test_answer);
  RUN_TEST(test_chatter_parsing);
  RUN_TEST(test_moods);
  RUN_TEST(test_last_minute);
  RUN_TEST(test_feed);
  RUN_TEST(test_quick_after_calm);
  RUN_TEST(test_long_line);
  return UNITY_END();
}
