// The look: black ink on white paper. Everything on screen is one of four things: a rule, scaled text, the drawn
// numerals, or art. All of it is drawn as smooth shapes at the size asked for, never as an enlarged picture.
#include "ui.h"

#include "logo.h"

#include <M5Unified.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstring>

namespace xtal {
namespace {

constexpr int kWidth = 320;
constexpr int kHeight = 240;
constexpr int kMargin = 8;
constexpr int kInner = kWidth - 2 * kMargin;
constexpr uint32_t kShowAgeMs = 10000;
constexpr uint32_t kFrameMs = 125;  // the emblem on the connecting screens, 8 frames a second

// Eight steps from paper to ink, then four of green and four of red for smooth edges.
constexpr uint32_t kRgb[16] = {0xFFFFFF, 0xDADADA, 0xB6B6B6, 0x929292, 0x6D6D6D, 0x494949, 0x242424, 0x000000,
                               0xBFDBC9, 0x80B793, 0x40935E, 0x007028, 0xF1BFC4, 0xE28089, 0xD4404F, 0xC50014};
enum class Ink : uint8_t { Black, White, Green, Red };  // White is only for use on black

// The screen is drawn in two halves through one 320 x 120 canvas of 4 bits per pixel: 19,200 bytes. When that much
// memory cannot be had, drawing goes straight to the display: the same picture, with a blink and no animation.
constexpr int kStrip = 120;
M5Canvas canvas(&M5.Display);
bool useCanvas = false;
int clipTop = 0;  // the screen rows being drawn now
int clipBottom = kHeight;

void rect(int x, int y, int w, int h, uint8_t step) {
  const int top = std::max(y, clipTop);
  const int bottom = std::min(y + h, clipBottom);
  if (top >= bottom || w <= 0) return;
  // The canvas takes palette indexes, the display takes RGB. Must stay uint32_t: M5GFX reads the format from the type.
  if (useCanvas) {
    canvas.fillRect(x, top - clipTop, w, bottom - top, static_cast<uint32_t>(step));
  } else {
    M5.Display.fillRect(x, top, w, bottom - top, kRgb[step]);
  }
}

void rule(int y, int thickness) { rect(kMargin, y, kInner, thickness, 7); }

// One row of a shape: how much of each pixel it covers, 0 to 256.
int16_t cover[kWidth];

void inkRow(int y, int from, int to, Ink ink) {
  from = std::max(from, 0);
  to = std::min(to, kWidth);
  int runStart = from;
  int run = -1;
  for (int x = from; x <= to; x++) {
    int step = -1;
    if (x < to && cover[x] > 0) {
      const int c = std::min<int>(cover[x], 256);
      switch (ink) {
        case Ink::Black: step = (c * 7 + 128) / 256; break;
        case Ink::White: step = 7 - (c * 7 + 128) / 256; break;
        case Ink::Green: step = c < 32 ? -1 : 7 + (c * 4 + 128) / 256; break;
        case Ink::Red: step = c < 32 ? -1 : 11 + (c * 4 + 128) / 256; break;
      }
    }
    if (step == 0 && ink != Ink::White) step = -1;  // paper already
    if (step == run) continue;
    if (run >= 0) rect(runStart, y, x - runStart, 1, static_cast<uint8_t>(run));
    runStart = x;
    run = step;
  }
}

// ---- Shapes: outlines of lines and curves, filled with smooth edges ----

struct Shape {
  struct Edge { int16_t x0, y0, x1, y1; };  // 1/32 pixel
  static constexpr size_t kMax = 256;
  Edge edges[kMax];
  size_t count = 0;
  float originX = 0, originY = 0;
  float turnW = 0, turnH = 0;  // when set, the shape is turned upside down in a box of this size
  float startX = 0, startY = 0, atX = 0, atY = 0;

  void begin(float x, float y) { originX = x; originY = y; turnW = turnH = 0; count = 0; }
  void move(float x, float y) { startX = atX = x; startY = atY = y; }

  void line(float x, float y) {
    const auto fixed = [](float v) { return static_cast<int16_t>(std::lround(v * 32)); };
    const auto px = [&](float v) { return fixed(originX + (turnW > 0 ? turnW - v : v)); };
    const auto py = [&](float v) { return fixed(originY + (turnH > 0 ? turnH - v : v)); };
    const Edge e{px(atX), py(atY), px(x), py(y)};
    if (e.y0 != e.y1 && count < kMax) edges[count++] = e;
    atX = x;
    atY = y;
  }
  void close() { line(startX, startY); }
  void box(float x, float y, float w, float h) {
    move(x, y);
    line(x + w, y);
    line(x + w, y + h);
    line(x, y + h);
    close();
  }

  void curve(float ax, float ay, float bx, float by, float x, float y) {
    constexpr int kSteps = 8;
    const float x0 = atX, y0 = atY;
    for (int i = 1; i <= kSteps; i++) {
      const float t = static_cast<float>(i) / kSteps, u = 1 - t;
      const float p = u * u * u, q = 3 * u * u * t, r = 3 * u * t * t, s = t * t * t;
      line(p * x0 + q * ax + r * bx + s * x, p * y0 + q * ay + r * by + s * y);
    }
  }
  // Quarter turns, a little squarer than a circle. `across` leaves sideways, `along` leaves up or down.
  static constexpr float kSquare = 0.62f;
  void across(float x, float y) { curve(atX + (x - atX) * kSquare, atY, x, y + (atY - y) * kSquare, x, y); }
  void along(float x, float y) { curve(atX, atY + (y - atY) * kSquare, x + (atX - x) * kSquare, y, x, y); }

  void fill(Ink ink) const;
};
Shape shape;

void coverSpan(int from, int to) {  // 1/32 pixel, on one of the eight lines in a row
  from = std::max(from, 0);
  to = std::min(to, kWidth * 32);
  if (from >= to) return;
  const int first = from >> 5, last = to >> 5;
  if (first == last) {
    cover[first] += to - from;
    return;
  }
  cover[first] += 32 - (from & 31);
  for (int x = first + 1; x < last; x++) cover[x] += 32;
  if (last < kWidth) cover[last] += to & 31;
}

void Shape::fill(Ink ink) const {
  int left = INT16_MAX, right = INT16_MIN, top = INT16_MAX, bottom = INT16_MIN;
  for (size_t i = 0; i < count; i++) {
    const Edge& e = edges[i];
    left = std::min<int>(left, std::min(e.x0, e.x1));
    right = std::max<int>(right, std::max(e.x0, e.x1));
    top = std::min<int>(top, std::min(e.y0, e.y1));
    bottom = std::max<int>(bottom, std::max(e.y0, e.y1));
  }
  if (count == 0) return;
  for (int y = std::max(top >> 5, clipTop); y < std::min((bottom + 31) >> 5, clipBottom); y++) {
    std::memset(cover, 0, sizeof(cover));
    // Most edges miss this row. Finding the few that matter once keeps redraws short, so button presses are not lost.
    static uint16_t near[kMax];
    size_t nearCount = 0;
    for (size_t i = 0; i < count; i++) {
      const Edge& e = edges[i];
      if (std::max(e.y0, e.y1) > y * 32 && std::min(e.y0, e.y1) < y * 32 + 32) near[nearCount++] = i;
    }
    for (int line = y * 32 + 2; line < y * 32 + 32; line += 4) {
      struct Crossing { int x, turn; } hits[16];
      size_t n = 0;
      for (size_t i = 0; i < nearCount; i++) {
        const Edge& e = edges[near[i]];
        if ((e.y0 <= line) == (e.y1 <= line) || n == 16) continue;
        const Crossing hit{e.x0 + (e.x1 - e.x0) * (line - e.y0) / (e.y1 - e.y0), e.y1 > e.y0 ? 1 : -1};
        size_t at = n++;
        for (; at > 0 && hits[at - 1].x > hit.x; at--) hits[at] = hits[at - 1];
        hits[at] = hit;
      }
      int turns = 0;
      for (size_t i = 0; i + 1 < n; i++) {
        turns += hits[i].turn;
        if (turns != 0) coverSpan(hits[i].x, hits[i + 1].x);
      }
    }
    inkRow(y, left >> 5, (right >> 5) + 1, ink);
  }
}

// ---- Numerals: a heavy, narrow poster face, built for the width there is ----

struct Face {
  int w, h;     // of one digit
  int stem;     // upright strokes, whole pixels so they stay sharp
  int bar;      // level strokes
  int gap;
};

Face makeFace(int w, int h) {
  Face f;
  f.w = w;
  f.h = std::min(h, w * 7 / 2);
  f.stem = std::max(1, (w * 34 + 50) / 100);
  f.bar = std::max(1, std::min((f.h * 15 + 50) / 100, (f.stem * 85 + 50) / 100));
  f.gap = std::max(w >= 14 ? 2 : 1, (w * 8 + 50) / 100);
  return f;
}

int glyphWidth(char c, const Face& f) {
  switch (c) {
    case '.':
    case ',': return f.stem;
    case '+':
    case '-': return f.w * 9 / 10;
    case '/': return f.w * 8 / 10;
    case '%': return f.w * 17 / 10;
    default: return f.w;
  }
}

int numberWidth(const char* text, const Face& f) {
  int width = -f.gap;
  for (; *text != '\0'; text++) width += glyphWidth(*text, f) + f.gap;
  return width;
}

// The largest face no taller than `h` whose digits fit in `maxWidth`.
Face fitFace(const char* text, int maxWidth, int h) {
  int w = h * 69 / 100;
  while (w > 3 && numberWidth(text, makeFace(w, h)) > maxWidth) w--;
  return makeFace(w, h);
}

// A closed loop: the whole of 0, half of 8, most of 6 and 9.
void ring(Shape& s, float x0, float y0, float x1, float y1, float stem, float bar) {
  const float mid = (x0 + x1) / 2;
  const float turn = std::min((x1 - x0) * 0.56f, (y1 - y0) / 2);
  s.move(x0, y0 + turn);
  s.along(mid, y0);
  s.across(x1, y0 + turn);
  s.line(x1, y1 - turn);
  s.along(mid, y1);
  s.across(x0, y1 - turn);
  s.close();
  s.move(x0 + stem, y0 + turn);  // the hole, the other way round
  s.line(x0 + stem, y1 - turn);
  s.along(mid, y1 - bar);
  s.across(x1 - stem, y1 - turn);
  s.line(x1 - stem, y0 + turn);
  s.along(mid, y0 + bar);
  s.across(x0 + stem, y0 + turn);
}

void glyph(char c, int x, int y, const Face& f, Ink ink) {
  Shape& s = shape;
  s.begin(x, y);
  const float w = f.w, h = f.h, stem = f.stem, bar = f.bar;
  const float mid = w / 2, half = std::round(h * 0.48f);  // where the two halves of a digit meet
  const float turn = std::min(w * 0.56f, (half + bar / 2) / 2);
  const float cut = std::max(turn, std::round(h * 0.31f));  // where the open ends of 2, 3, 5, 6 and 9 stop
  switch (c) {
    case '0': ring(s, 0, 0, w, h, stem, bar); break;
    case '1': {
      const float left = std::round((w - stem) / 2), in = std::floor(w * 0.07f);
      s.move(left + stem, 0);
      s.line(left + stem, h - bar);
      s.line(w - in, h - bar);
      s.line(w - in, h);
      s.line(in, h);
      s.line(in, h - bar);
      s.line(left, h - bar);
      s.line(left, bar * 2.2f);
      s.line(in, bar * 2.2f);
      s.line(in, bar * 1.2f);
      s.curve(left, bar * 1.15f, left + stem * 0.2f, bar * 0.5f, left + stem * 0.28f, 0);
      s.close();
      break;
    }
    case '2':
      s.move(0, cut);
      s.line(0, turn);
      s.along(mid, 0);
      s.across(w, turn);
      s.line(w, h * 0.33f);
      s.curve(w, h * 0.52f, stem * 1.12f, h * 0.68f, stem * 1.12f, h - bar);
      s.line(w, h - bar);
      s.line(w, h);
      s.line(0, h);
      s.line(0, h - bar);
      s.curve(0, h * 0.60f, w - stem, h * 0.48f, w - stem, h * 0.31f);
      s.line(w - stem, turn);
      s.along(mid, bar);
      s.across(stem, turn);
      s.line(stem, cut);
      s.close();
      break;
    case '3':
      s.move(0, cut);
      s.line(0, turn);
      s.along(mid, 0);
      s.across(w - stem * 0.08f, turn);
      s.line(w - stem * 0.08f, half - turn * 0.6f);
      s.along(w - stem * 0.5f, half);
      s.across(w, half + turn * 0.6f);
      s.line(w, h - turn);
      s.along(mid, h);
      s.across(0, h - turn);
      s.line(0, h - cut);
      s.line(stem, h - cut);
      s.line(stem, h - turn);
      s.along(mid, h - bar);
      s.across(w - stem, h - turn);
      s.line(w - stem, half + bar / 2 + (turn - bar) * 0.8f);
      s.along(mid, half + bar / 2);
      s.line(w * 0.36f, half + bar / 2);
      s.line(w * 0.36f, half - bar / 2);
      s.line(mid, half - bar / 2);
      s.across(w - stem * 1.08f, half - bar / 2 - (turn - bar) * 0.8f);
      s.line(w - stem * 1.08f, turn);
      s.along(mid, bar);
      s.across(stem, turn);
      s.line(stem, cut);
      s.close();
      break;
    case '4': {
      const float right = w - std::round(w * 0.1f), top = std::round(h * 0.66f);
      s.move(right - stem * 1.25f, 0);
      s.line(right, 0);
      s.line(right, top);
      s.line(w, top);
      s.line(w, top + bar);
      s.line(right, top + bar);
      s.line(right, h);
      s.line(right - stem, h);
      s.line(right - stem, top + bar);
      s.line(0, top + bar);
      s.line(0, top - bar * 0.2f);
      s.close();
      s.move(right - stem, h * 0.24f);
      s.line(stem * 0.85f, top);
      s.line(right - stem, top);
      s.close();
      break;
    }
    case '5': {
      const float bowl = std::round(h * 0.35f), back = bowl + bar * 1.5f;
      const float end = std::min(h - turn, std::max(h - cut, back + bar));
      s.move(0, 0);
      s.line(w - stem * 0.15f, 0);
      s.line(w - stem * 0.15f, bar);
      s.line(stem, bar);
      s.line(stem, bowl + bar * 0.5f);
      s.curve(stem * 1.2f, bowl + bar * 0.1f, mid * 0.95f, bowl, w * 0.56f, bowl);
      s.across(w, bowl + turn);
      s.line(w, h - turn);
      s.along(mid, h);
      s.across(0, h - turn);
      s.line(0, end);
      s.line(stem, end);
      s.line(stem, h - turn);
      s.along(mid, h - bar);
      s.across(w - stem, h - turn);
      s.line(w - stem, bowl + turn);
      s.along(mid, bowl + bar);
      s.across(stem, back);
      s.line(0, back);
      s.close();
      break;
    }
    case '9':
      s.turnW = w;
      s.turnH = h;
      [[fallthrough]];
    case '6':
      s.move(0, turn);
      s.along(mid, 0);
      s.across(w, turn);
      s.line(w, cut);
      s.line(w - stem, cut);
      s.line(w - stem, turn);
      s.along(mid, bar);
      s.across(stem, turn);
      s.line(stem, h - turn);
      s.line(0, h - turn);
      s.close();
      ring(s, 0, std::round(h * 0.38f), w, h, stem, bar);
      break;
    case '7':
      s.move(0, 0);
      s.line(w, 0);
      s.line(w, bar * 1.1f);
      s.curve(w * 0.80f, h * 0.38f, w * 0.18f + stem * 1.08f, h * 0.62f, w * 0.18f + stem * 1.08f, h);
      s.line(w * 0.18f, h);
      s.curve(w * 0.18f, h * 0.62f, w * 0.72f - stem * 0.3f, h * 0.38f, w - stem * 1.12f, bar);
      s.line(0, bar);
      s.close();
      break;
    case '8': {
      const float in = stem * 0.12f;
      ring(s, in, 0, w - in, half + bar / 2, stem, bar);
      ring(s, 0, half - bar / 2, w, h, stem, bar);
      break;
    }
    case '.':
    case ',':
      s.move(0, h - stem);
      s.line(stem, h - stem);
      s.line(stem, h);
      if (c == ',') {
        const float tail = std::min(stem * 0.65f, 5.0f);
        s.line(stem * 0.4f, h + tail);
        s.line(0, h + tail);
      }
      s.line(0, h);
      s.close();
      break;
    case '+':
    case '-': {
      const float wide = glyphWidth(c, f), y0 = std::round((h - bar) / 2);
      s.box(0, y0, wide, bar);
      if (c == '+') {
        const float x0 = std::round((wide - bar) / 2), y1 = y0 + bar / 2 - wide / 2;
        s.box(x0, y1, bar, wide);
      }
      break;
    }
    case '/':
    case '%': {
      const float wide = glyphWidth(c, f), lean = c == '%' ? wide * 0.25f : 0, thick = std::max(1.3f, stem * 0.75f);
      s.move(wide - lean - thick, 0);
      s.line(wide - lean, 0);
      s.line(lean + thick, h);
      s.line(lean, h);
      s.close();
      if (c == '%') {
        const float size = std::round(w * 0.78f), tall = std::round(h * 0.52f), thin = std::max(1.2f, stem * 0.7f);
        ring(s, 0, 0, size, tall, thin, thin);
        ring(s, wide - size, h - tall, wide, h, thin, thin);
      }
      break;
    }
    default: return;
  }
  s.fill(ink);
}

// `y` is the top of the digits. Returns the width.
int number(const char* text, int x, int y, const Face& f, Ink ink) {
  const int start = x;
  for (; *text != '\0'; text++) {
    glyph(*text, x, y, f, ink);
    x += glyphWidth(*text, f) + f.gap;
  }
  return x - f.gap - start;
}

// ---- Text: the 24-point fonts in M5GFX, scaled down with smooth edges ----

using Font = lgfx::GFXfont;
const Font& kBold = fonts::FreeSansBold24pt7b;
const Font& kPlain = fonts::FreeSans24pt7b;

const lgfx::GFXglyph* letter(const Font& font, char c) {
  const auto code = static_cast<uint8_t>(c);
  return code < font.first || code > font.last ? nullptr : &font.glyph[code - font.first];
}

int capHeight(const Font& font) { return letter(font, 'H')->height; }

int textWidth(const Font& font, const char* text, size_t length, int cap) {
  int width = 0;
  for (size_t i = 0; i < length; i++) {
    if (const auto* g = letter(font, text[i])) width += g->xAdvance;
  }
  return (width * cap + capHeight(font) - 1) / capHeight(font);
}

enum class Align : uint8_t { Left, Center, Right };

// `y` is the top of the capitals and `cap` their height. Text that is too wide gets smaller. Returns the width.
int text(const Font& font, const char* chars, size_t length, int x, int y, int maxWidth, int cap, Ink ink,
         Align align = Align::Left) {
  while (cap > 4 && textWidth(font, chars, length, cap) > maxWidth) cap--;
  const int width = textWidth(font, chars, length, cap);
  if (align == Align::Center) x -= width / 2;
  if (align == Align::Right) x -= width;

  const int full = capHeight(font);
  // Each pixel is the average of 4 x 4 points of the large letter.
  const auto point = [&](int quarter) { return ((quarter * 2 + 1) * full) / (cap * 8); };
  for (int row = std::max(-cap / 3, clipTop - y); row < std::min(cap + cap / 2, clipBottom - y); row++) {
    std::memset(cover, 0, sizeof(cover));
    int pen = 0;
    for (size_t i = 0; i < length; i++) {
      const auto* g = letter(font, chars[i]);
      if (g == nullptr) continue;
      const uint8_t* bits = font.bitmap + g->bitmapOffset;
      const int left = pen + g->xOffset;
      const int from = std::max(0, left * cap / full + x), to = std::min(kWidth, (left + g->width) * cap / full + x + 1);
      for (int j = 0; j < 4; j++) {
        const int at = row * 4 + j;
        const int gy = (at < 0 ? -point(-at - 1) - 1 : point(at)) - full - g->yOffset;
        if (gy < 0 || gy >= g->height) continue;
        for (int px = from; px < to; px++) {
          for (int k = 0; k < 4; k++) {
            const int gx = point((px - x) * 4 + k) - left;
            if (gx < 0 || gx >= g->width) continue;
            const int bit = gy * g->width + gx;
            if (bits[bit >> 3] & (0x80 >> (bit & 7))) cover[px] += 19;  // a little more than its share, so small text is black
          }
        }
      }
      pen += g->xAdvance;
    }
    inkRow(y + row, x - 2, x + width + 4, ink);
  }
  return width;
}

int text(const Font& font, const char* chars, int x, int y, int maxWidth, int cap, Ink ink, Align align = Align::Left) {
  return text(font, chars, std::strlen(chars), x, y, maxWidth, cap, ink, align);
}

// Breaks between words, and at a line feed. Returns the y after the last line. With `draw` off it only measures.
int paragraph(const char* words, int y, int cap, int lineHeight, bool draw = true) {
  while (*words != '\0') {
    size_t length = 0;
    for (size_t end = 0; words[end] != '\0' && words[end] != '\n';) {
      end += std::strcspn(words + end + (end > 0), " \n") + (end > 0);
      if (length > 0 && textWidth(kPlain, words, end, cap) > kInner) break;
      length = end;
    }
    if (draw) text(kPlain, words, length, kMargin, y, kInner, cap, Ink::Black);
    y += lineHeight;
    words += length;
    while (*words == ' ' || *words == '\n') words++;
  }
  return y;
}

// ---- Art ----

// The emblem on the two connecting screens.
constexpr int kLargeRadius = 63;
constexpr int kSmallRadius = 48;

struct Art { int w, h; const uint8_t* pixels; };
const Art kSmall{kSmallLogoWidth, kSmallLogoHeight, kSmallLogo};
const Art kMedium{kMediumLogoWidth, kMediumLogoHeight, kMediumLogo};
const Art kWide{kWideLogoWidth, kWideLogoHeight, kWideLogo};
const Art kLarge{kLargeLogoWidth, kLargeLogoHeight, kLargeLogo};

void draw(const Art& a, int x, int y) {
  const int rowBytes = (a.w + 1) / 2;
  for (int j = std::max(0, clipTop - y); j < std::min(a.h, clipBottom - y); j++) {
    const auto at = [&](int i) { return a.pixels[j * rowBytes + i / 2] >> (i % 2 ? 0 : 4) & 15; };
    for (int i = 0, start = 0; i < a.w; i = start) {
      const int step = at(i);
      for (start = i + 1; start < a.w && at(start) == step;) start++;
      if (step != 0) rect(x + i, y + j, start - i, 1, static_cast<uint8_t>(step));
    }
  }
}

#if __has_include("emblem.h")
// Artwork kept out of Git, drawn as it is. It stands still.
#include "emblem.h"
constexpr bool kEmblemMoves = false;

void emblem(int cx, int cy, int radius, uint32_t) {
  draw(Art{radius * 2, radius * 2, radius == kLargeRadius ? kLargeEmblem : kSmallEmblem}, cx - radius, cy - radius);
}
#else
constexpr bool kEmblemMoves = true;

struct Point { float x, y; };

// A brush stroke along a curve: a needle point at both ends, fullest halfway.
void brush(Point a, Point b, Point c, Point d, float width, float scale) {
  constexpr int kSteps = 18;
  Point sides[2][kSteps + 1];
  for (int i = 0; i <= kSteps; i++) {
    const float t = static_cast<float>(i) / kSteps, u = 1 - t;
    const auto at = [&](float p, float q, float r, float s) {
      return u * u * u * p + 3 * u * u * t * q + 3 * u * t * t * r + t * t * t * s;
    };
    const auto slope = [&](float p, float q, float r, float s) {
      return u * u * (q - p) + 2 * u * t * (r - q) + t * t * (s - r);
    };
    const float x = at(a.x, b.x, c.x, d.x), y = at(a.y, b.y, c.y, d.y);
    const float dx = slope(a.x, b.x, c.x, d.x), dy = slope(a.y, b.y, c.y, d.y);
    const float rise = t < 0.5f ? 2 * t : 2 - 2 * t;
    const float reach = width / 2 * rise * rise * (3 - 2 * rise) / std::max(0.001f, std::sqrt(dx * dx + dy * dy));
    sides[0][i] = {(x - dy * reach) * scale, (y + dx * reach) * scale};
    sides[1][i] = {(x + dy * reach) * scale, (y - dx * reach) * scale};
  }
  shape.move(sides[0][0].x, sides[0][0].y);
  for (int i = 1; i <= kSteps; i++) shape.line(sides[0][i].x, sides[0][i].y);
  for (int i = kSteps; i >= 0; i--) shape.line(sides[1][i].x, sides[1][i].y);
  shape.close();
}

void circle(float cx, float cy, float r, bool hole) {
  constexpr float k = 0.5523f;
  const float d = hole ? -r : r;
  shape.move(cx - d, cy);
  shape.curve(cx - d, cy - r * k, cx - d * k, cy - r, cx, cy - r);
  shape.curve(cx + d * k, cy - r, cx + d, cy - r * k, cx + d, cy);
  shape.curve(cx + d, cy + r * k, cx + d * k, cy + r, cx, cy + r);
  shape.curve(cx - d * k, cy + r, cx - d, cy + r * k, cx - d, cy);
}

// A stroke through the middle of the emblem or beside it. `turn` is 1, or -1 for the same stroke after half a turn.
void stroke(Point a, Point b, Point c, Point d, float width, float scale, int turn = 1) {
  const auto at = [&](Point p) { return Point{p.x * turn, p.y * turn}; };
  brush(at(a), at(b), at(c), at(d), width, scale);
}

// The emblem: the logo's X as liquid. Two bent strokes run together in the middle, each with a thin echo, and the whole
// is the same after half a turn. The circle swells like a brush stroke. `frame` makes the strokes bend slowly to and
// fro, once in eight seconds.
void emblem(int cx, int cy, int radius, uint32_t frame) {
  const float scale = radius / 100.0f;
  const float sway = 20 * std::sin(static_cast<float>(frame % 64) * 6.2831853f / 64);
  shape.begin(cx, cy);
  circle(0, 0, 100 * scale, false);
  circle(-2 * scale, -2 * scale, 91 * scale, true);
  stroke({-82, -42}, {34 + sway, -80}, {-34 - sway, 80}, {82, 42}, 38, scale);
  stroke({42, -81}, {44 + sway, 2}, {-44 - sway, -2}, {-42, 81}, 25, scale);
  for (int turn : {1, -1}) stroke({-88, -12}, {-36 + sway / 2, -30}, {-40 - sway / 2, 22}, {-62, 63}, 14, scale, turn);
  shape.fill(Ink::Black);
}
#endif

// ---- Screens ----

constexpr size_t kRows = 6;  // questions on screen at once

// Everything on screen, so an unchanged frame can be skipped. Always zeroed first, because it is compared with memcmp.
struct View {
  Screen screen;
  Link link;
  MarketStatus status;
  bool hasMoney;
  bool hasTicker;
  bool paused;
  int8_t direction;
  int8_t batteryBars;  // 0 to 4, or -1 for no symbol
  bool charging;
  char symbol[16];
  char position[16];
  char age[24];
  char price[40];
  char change[40];
  char coins[40];
  char value[40];
  char cash[40];
  char total[40];
  Page page;
  bool failed;
  AskState ask;
  uint8_t marked;                     // the row in `rows` that is marked
  char rows[kRows][sizeof(Question::text)];
  char asked[sizeof(Question::text)];
  char answer[kAnswerSize];
  Post posts[Chatter::kPosts];
};

View shown;
bool hasShown = false;
uint32_t shownFrame = 0;

void amount(const char* label, const char* value, int x, int y) {
  constexpr int kColumn = kWidth / 2 - kMargin - 6;
  text(kPlain, label, x, y, kColumn, 9, Ink::Black);
  number(value, x, y + 13, fitFace(value, kColumn, 13), Ink::Black);
}

void moneyStrip(const View& v, int y) {
  amount("Cash (XT)", v.cash, kMargin, y);
  amount("Total worth (XT)", v.total, kWidth / 2 + 6, y);
}

// "Paused" as a black tag, then the age of old data. Ends at the right margin.
void notice(const View& v, int y, int cap) {
  int right = kWidth - kMargin;
  if (v.age[0] != '\0') right -= text(kPlain, v.age, right, y, 140, cap, Ink::Black, Align::Right) + 6;
  if (!v.paused) return;
  const int width = textWidth(kBold, "Paused", 6, cap) + 8;
  rect(right - width, y - 4, width, cap + 8, 7);
  text(kBold, "Paused", right - width + 4, y, width, cap, Ink::White);
}

// A battery with up to four bars, and a bolt beside it while charging. Empty is red. Returns the left edge.
int battery(const View& v, int right, int y) {
  if (v.batteryBars < 0) return right;
  constexpr int kBody = 25, kTall = 13;
  const uint8_t line = v.batteryBars == 0 ? 15 : 7;
  int x = right - kBody - 2;
  rect(x, y, kBody, kTall, line);
  rect(x + 2, y + 2, kBody - 4, kTall - 4, 0);
  rect(x + kBody, y + 4, 2, kTall - 8, line);
  for (int i = 0; i < v.batteryBars; i++) rect(x + 3 + i * 5, y + 3, 4, kTall - 6, 7);
  if (!v.charging) return x;
  x -= 11;
  shape.begin(x, y);
  shape.move(5.5f, 0);
  shape.line(0, 7.5f);
  shape.line(3.5f, 7.5f);
  shape.line(2.5f, 13);
  shape.line(8, 5.5f);
  shape.line(4.5f, 5.5f);
  shape.close();
  shape.fill(Ink::Black);
  return x;
}

// What each button does, right above it. An empty label draws nothing.
void tabs(const char* left, const char* middle, const char* right) {
  int x = 65;
  for (const char* label : {left, middle, right}) {
    if (label[0] != '\0') {
      rect(x - 36, 225, 72, 15, 7);
      text(kBold, label, x, 227, 68, 10, Ink::White, Align::Center);
    }
    x += 95;
  }
}

void drawTicker(const View& v) {
  draw(kSmall, kMargin, 2);
  const int right = battery(v, kWidth - kMargin, 16) - (v.batteryBars < 0 ? 0 : 9);
  const Face small = fitFace(v.position, 70, 18);
  const int positionWidth = numberWidth(v.position, small);
  text(kBold, v.symbol, 52, 11, right - positionWidth - 12 - 52, 21, Ink::Black);
  number(v.position, right - positionWidth, 14, small, Ink::Black);
  rule(41, 5);

  const Face big = fitFace(v.price, kInner, 77);
  number(v.price, kMargin, 52 + (77 - big.h) / 2, big, Ink::Black);

  const Ink ink = v.direction > 0 ? Ink::Green : v.direction < 0 ? Ink::Red : Ink::Black;
  const Face change = fitFace(v.change, 88, 15);
  const int width = number(v.change, kMargin, 138, change, ink);
  text(kPlain, "this season", kMargin + width + 5, 143, 70, 9, Ink::Black);
  notice(v, 143, 9);

  rule(158, 2);
  amount("Coins held", v.coins, kMargin, 164);
  amount("Value (XT)", v.value, kWidth / 2 + 6, 164);
  moneyStrip(v, 195);

  tabs("Ask", "Next", "Chatter");
}

void message(const char* title, const char* body, int y = 66, int cap = 12, int lineHeight = 21) {
  text(kBold, title, kMargin, y, kInner, 20, Ink::Black);
  rule(y + 29, 5);
  paragraph(body, y + 43, cap, lineHeight);
}

void plainMessage(const View& v, const char* title, const char* body) {
  draw(kMedium, kMargin, 3);
  battery(v, kWidth - kMargin, 16);
  message(title, body);
}

// ---- Questions and chatter ----

// `note` is small, under the battery's left side.
void pageHeader(const View& v, const char* title, const char* note = "") {
  draw(kSmall, kMargin, 2);
  const int right = battery(v, kWidth - kMargin, 16) - 9;
  const int width = text(kBold, title, 52, 13, 150, 17, Ink::Black);
  text(kPlain, note, right, 18, right - 52 - width - 8, 10, Ink::Black, Align::Right);
  rule(41, 5);
}

void drawAsk(const View& v) {
  pageHeader(v, "Ask Claude");
  if (v.rows[0][0] == '\0') {
    paragraph(v.failed ? "No questions from XTAL right now. Trying again on its own." : "Getting the questions...", 62, 12, 21);
    tabs("", "", "Prices");
    return;
  }
  constexpr int kTall = 28;
  for (size_t i = 0; i < kRows; i++) {
    const int y = 51 + static_cast<int>(i) * kTall;
    const bool marked = i == v.marked;
    if (marked) rect(kMargin, y, kInner, kTall, 7);
    text(marked ? kBold : kPlain, v.rows[i], kMargin + 8, y + 8, kInner - 16, 12, marked ? Ink::White : Ink::Black);
  }
  tabs("Ask", "Next", "Prices");
}

void drawAnswer(const View& v) {
  pageHeader(v, "Ask Claude");
  text(kBold, v.asked, kMargin, 55, kInner, 12, Ink::Black);
  rule(76, 2);
  constexpr int kTop = 87, kBottom = 221;
  switch (v.ask) {
    case AskState::Waiting:
      paragraph("Claude is looking...", kTop, 16, 24);
      break;
    case AskState::Answered: {
      int cap = 20;  // as large as fits
      while (cap > 9 && paragraph(v.answer, kTop, cap, cap * 3 / 2, false) > kBottom) cap--;
      paragraph(v.answer, kTop, cap, cap * 3 / 2);
      break;
    }
    case AskState::DailyLimit:
      paragraph("No questions left for today. You can ask again after midnight, Pacific time.", kTop, 14, 23);
      break;
    default:
      paragraph("No answer this time. Try again in a moment.", kTop, 14, 23);
      break;
  }
  tabs(v.ask == AskState::Waiting ? "" : "Questions", "", "Prices");
}

void drawChatter(const View& v) {
  pageHeader(v, "Chatter", "made up by AI");
  if (v.posts[0].text[0] == '\0') {
    paragraph(v.failed ? "No chatter from XTAL right now. Trying again on its own." : "Getting the chatter...", 62, 12, 21);
  }
  int y = 54;
  for (const Post& post : v.posts) {
    constexpr int kCap = 12, kLine = 18;
    if (post.text[0] == '\0' || paragraph(post.text, y + 15, kCap, kLine, false) > 224) break;
    const Ink ink = post.mood == Mood::Calm ? Ink::Black
                    : post.mood == Mood::Up || post.mood == Mood::Moon ? Ink::Green : Ink::Red;
    text(kBold, post.handle, kMargin, y, kInner, 9, ink);
    y = paragraph(post.text, y + 15, kCap, kLine) + 6;
  }
  tabs("Ask", "", "Prices");
}

// Where the emblem is on the two connecting screens.
struct Disc { int x, y, r; };
Disc emblemDisc(Link link) { return link == Link::Loading ? Disc{71, 71, kLargeRadius} : Disc{56, 54, kSmallRadius}; }

void drawConnecting(const View& v, uint32_t frame) {
  const Disc disc = emblemDisc(v.link);
  emblem(disc.x, disc.y, disc.r, frame);
  battery(v, kWidth - kMargin, 219);  // the logo is in the top corner
  if (v.link == Link::Loading) {
    draw(kLarge, kWidth - kMargin - kLarge.w, 8);
    message("Connecting to XTAL", "Wi-Fi is working. Getting your prices.", 152);
  } else {
    draw(kWide, kWidth - kMargin - kWide.w, 6);
    message("Connecting to Wi-Fi",
            "If this takes over a minute, check the Wi-Fi name and password in secrets.h, then load the firmware "
            "again.\nOnly 2.4 GHz Wi-Fi works.",
            114, 11, 19);
  }
}

void drawMarketClosed(const View& v) {
  switch (v.status) {
    case MarketStatus::Halted:
      plainMessage(v, "Trading halted", "XTAL stopped trading for now. Prices come back here on their own.");
      break;
    case MarketStatus::Pending:
      plainMessage(v, "Market not open yet", "The season has not started. Prices appear when it opens.");
      break;
    default:
      plainMessage(v, "Market closed", "No season is open right now. Prices come back when the next one opens.");
      break;
  }
  text(kPlain, v.age, kMargin, 170, kInner, 11, Ink::Black);
  if (!v.hasMoney) return;
  rule(190, 2);
  moneyStrip(v, 199);
}

void drawView(const View& v, uint32_t frame) {
  switch (v.screen) {
    case Screen::Setup:
      plainMessage(v, "Setup needed",
                   "Put your Wi-Fi name, Wi-Fi password and XTAL key in secrets.h, then load the firmware again.");
      break;
    case Screen::Connecting: drawConnecting(v, frame); break;
    case Screen::WifiLost:
      plainMessage(v, "Wi-Fi lost", "Reconnecting on its own. If it stays like this, check that your Wi-Fi is on.");
      break;
    case Screen::KeyRefused:
      plainMessage(v, "Key refused",
                   "XTAL may be having trouble, so wait a few minutes first. If this stays, check or replace the key "
                   "in XTAL Settings. Put a new key in secrets.h and load the firmware again.");
      break;
    case Screen::AccountRefused:
      plainMessage(v, "Account refused",
                   "XTAL did not accept this account. It may be suspended or not be a player. Sign in at "
                   "xtal-market.com to check.");
      break;
    case Screen::Unavailable:
      plainMessage(v, "XTAL unavailable",
                   "No usable answer from XTAL. Trying again on its own. If this stays, check that your internet is "
                   "working.");
      break;
    case Screen::NotInSeason:
      plainMessage(v, "Not in this season",
                   "Your account has no wallet in this season. Sign in at xtal-market.com to check.");
      break;
    case Screen::MarketClosed: drawMarketClosed(v); break;
    case Screen::Ticker:
      if (v.page == Page::Ask) {
        drawAsk(v);
      } else if (v.page == Page::Answer) {
        drawAnswer(v);
      } else if (v.page == Page::Chatter) {
        drawChatter(v);
      } else if (v.hasTicker) {
        drawTicker(v);
      } else {
        plainMessage(v, "No tickers yet",
                     "The market is open but has nothing listed. Tickers appear here on their own.");
        rule(190, 2);
        moneyStrip(v, 199);
      }
      break;
  }
}

void fillPage(const PageState& pages, View& v) {
  v.page = pages.page;
  const Questions& questions = pages.extras.questions;
  switch (v.page) {
    case Page::Ask: {
      v.failed = pages.extras.questionsFailed;
      // The marked row stays in the middle where it can.
      const size_t last = questions.count > kRows ? questions.count - kRows : 0;
      const size_t first = std::min(pages.question > 2 ? pages.question - 2 : 0, last);
      v.marked = pages.question - first;
      for (size_t i = 0; i < kRows && first + i < questions.count; i++) {
        std::snprintf(v.rows[i], sizeof(v.rows[i]), "%s", questions.items[first + i].text);
      }
      break;
    }
    case Page::Answer:
      std::snprintf(v.asked, sizeof(v.asked), "%s", pages.asked);
      v.ask = pages.extras.answer.state;
      if (v.ask == AskState::Answered) std::snprintf(v.answer, sizeof(v.answer), "%s", pages.extras.answer.text);
      break;
    case Page::Chatter:
      v.failed = pages.extras.chatterFailed;
      for (size_t i = 0; i < pages.chatter.count(); i++) v.posts[i] = pages.chatter.post(i);
      break;
    case Page::Prices: break;
  }
}

void fillView(const AppState& state, size_t selected, uint32_t nowMs, const Battery& battery, const PageState& pages,
              View& v) {
  v.batteryBars = battery.level < 0 ? -1 : std::min(battery.level / 25, 4);
  v.charging = battery.level >= 0 && battery.charging;
  v.screen = chooseScreen(state, nowMs);
  if (v.screen == Screen::Connecting) v.link = state.link;
  if (v.screen != Screen::Ticker && v.screen != Screen::MarketClosed) return;
  if (pages.page != Page::Prices && pagesOpen(state, nowMs)) return fillPage(pages, v);

  const Wallet& wallet = state.wallet;
  v.status = wallet.status;
  v.hasMoney = wallet.inSeason;
  if (v.hasMoney) {
    formatCash(wallet.cash, v.cash, sizeof(v.cash));
    formatCash(wallet.netWorth, v.total, sizeof(v.total));
  }

  const uint32_t ageMs = nowMs - state.walletAtMs;
  if (ageMs > kShowAgeMs) std::snprintf(v.age, sizeof(v.age), "%u seconds old", static_cast<unsigned>(ageMs / 1000));

  v.hasTicker = v.screen == Screen::Ticker && selected < wallet.tickerCount;
  if (!v.hasTicker) return;

  const Ticker& ticker = wallet.tickers[selected];
  v.paused = ticker.paused;
  std::snprintf(v.symbol, sizeof(v.symbol), "%s", ticker.symbol);
  std::snprintf(v.position, sizeof(v.position), "%u/%u", static_cast<unsigned>(selected + 1),
                static_cast<unsigned>(wallet.tickerCount));
  formatPrice(ticker.priceE4, v.price, sizeof(v.price));
  formatPercent(ticker.changeBps, v.change, sizeof(v.change));
  v.direction = (ticker.changeBps > 0) - (ticker.changeBps < 0);
  formatCoins(ticker.heldCoins, v.coins, sizeof(v.coins));
  formatCash(ticker.heldValue, v.value, sizeof(v.value));
}

// Draws one part of the screen, half a screen at a time, and shows each half in one go.
template <typename Draw>
void show(int x, int y, int w, int h, const Draw& draw) {
  for (int top = y; top < y + h; top += kStrip) {
    clipTop = top;
    clipBottom = std::min(top + kStrip, y + h);
    canvas.fillScreen(static_cast<uint32_t>(0));
    draw();
    M5.Display.setClipRect(x, clipTop, w, clipBottom - clipTop);
    canvas.pushSprite(0, clipTop);
  }
  M5.Display.clearClipRect();
}

}  // namespace

void uiBegin() {
  canvas.setColorDepth(4);
  useCanvas = canvas.createSprite(kWidth, kStrip) != nullptr && canvas.hasPalette();
  for (size_t i = 0; useCanvas && i < 16; i++) canvas.setPaletteColor(i, kRgb[i]);
}

bool pagesOpen(const AppState& state, uint32_t nowMs) {
  return chooseScreen(state, nowMs) == Screen::Ticker && state.wallet.tickerCount > 0;
}

void uiDraw(const AppState& state, size_t selected, uint32_t nowMs, const Battery& battery, const PageState& pages) {
  static View next;  // over 2 KB, too much for the loop stack
  std::memset(&next, 0, sizeof(next));
  fillView(state, selected, nowMs, battery, pages, next);
  const uint32_t frame = nowMs / kFrameMs;
  const bool same = hasShown && std::memcmp(&next, &shown, sizeof(next)) == 0;
  if (same && (!useCanvas || !kEmblemMoves || next.screen != Screen::Connecting || frame == shownFrame)) return;

  M5.Display.startWrite();
  if (same) {
    const Disc d = emblemDisc(next.link);
    show(d.x - d.r, d.y - d.r, d.r * 2, d.r * 2, [&] { emblem(d.x, d.y, d.r, frame); });
  } else if (useCanvas) {
    show(0, 0, kWidth, kHeight, [&] { drawView(next, frame); });
  } else {
    M5.Display.fillScreen(kRgb[0]);
    drawView(next, frame);
  }
  M5.Display.endWrite();

  std::memcpy(&shown, &next, sizeof(next));
  hasShown = true;
  shownFrame = frame;
}

}  // namespace xtal
