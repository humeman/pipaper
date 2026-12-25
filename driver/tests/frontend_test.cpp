// Plain-assert tests for the renderers and the Frontend's poll/diff/redraw
// behaviour. No test framework and no hardware needed.

#include "base64.hpp"
#include "frontend.hpp"
#include "image.hpp"
#include "layout_renderer.hpp"
#include "renderer.hpp"
#include "text_renderer.hpp"
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <nlohmann/json.hpp>
#include <string>

namespace fs = std::filesystem;
using nlohmann::json;

static int failures = 0;

#define CHECK(cond)                                                            \
  do {                                                                         \
    if (!(cond)) {                                                             \
      ++failures;                                                              \
      std::cerr << __FILE__ << ":" << __LINE__ << ": CHECK failed: " #cond     \
                << std::endl;                                                  \
    }                                                                          \
  } while (0)

static const int W = 250;
static const int H = 122;

struct BBox {
  int count = 0;
  int minX = W, minY = H, maxX = -1, maxY = -1;
};

static BBox bounds(const std::vector<bool> &bitmap) {
  BBox b;
  for (int y = 0; y < H; ++y) {
    for (int x = 0; x < W; ++x) {
      if (bitmap[y * W + x]) {
        ++b.count;
        b.minX = std::min(b.minX, x);
        b.maxX = std::max(b.maxX, x);
        b.minY = std::min(b.minY, y);
        b.maxY = std::max(b.maxY, y);
      }
    }
  }
  return b;
}

static std::vector<bool> render_text(TextRenderer &r, const std::string &text) {
  return r.Render(json{{"text", text}}, W, H);
}

static std::vector<bool> render_text_sized(TextRenderer &r, const std::string &text,
                                           const json &max_size) {
  return r.Render(json{{"text", text}, {"max_size", max_size}}, W, H);
}

static int ink_height(const std::vector<bool> &bitmap) {
  BBox b = bounds(bitmap);
  return b.maxY - b.minY;
}

static void test_type_names() {
  CHECK(ParseRendererType("TEXT") == RendererType::TEXT);
  CHECK(ParseRendererType("LAYOUT") == RendererType::LAYOUT);
  CHECK(!ParseRendererType("text"));
  CHECK(!ParseRendererType("nope"));
  for (RendererType type : ALL_RENDERER_TYPES) {
    CHECK(ParseRendererType(RendererTypeName(type)) == type);
  }
}

static void test_text_renderer() {
  TextRenderer r(std::string(PIPAPER_TEST_ASSETS) + "/font.ttf");

  // Short text is capped at the default max_size (24px) rather than filling
  // the screen: one line of 24px text is nowhere near a third of the height...
  BBox hi = bounds(render_text(r, "Hi"));
  CHECK(hi.count > 0);
  CHECK(hi.maxY - hi.minY < 24);
  // ...but a bigger max_size lets it grow to fill the screen.
  CHECK(ink_height(render_text_sized(r, "Hi", 200)) > H / 3);
  CHECK(render_text_sized(r, "Hi", 24) == render_text(r, "Hi"));  // 24 is the default
  CHECK(ink_height(render_text_sized(r, "Hi", 12)) < ink_height(render_text(r, "Hi")));
  CHECK(render_text_sized(r, "Hi", 20.7) == render_text_sized(r, "Hi", 20)); // fractions round down
  // max_size is a ceiling, not a target: long text still shrinks below it.
  CHECK(ink_height(render_text_sized(r, std::string(400, 'a') + " b", 24)) < H);
  // Below the 8px floor is raised to the floor; absurdly large is capped at the screen.
  CHECK(render_text_sized(r, "Hi", 1) == render_text_sized(r, "Hi", 8));
  CHECK(render_text_sized(r, "Hi", -5) == render_text_sized(r, "Hi", 8));
  CHECK(render_text_sized(r, "Hi", 1e12) == render_text_sized(r, "Hi", 1000));

  // Nothing to draw, nothing drawn.
  CHECK(bounds(render_text(r, "")).count == 0);
  CHECK(bounds(render_text(r, "  \n \n ")).count == 0);

  // However awkward the input, ink stays off the outer 2px of the screen.
  const std::string long_paragraph =
      "The quick brown fox jumps over the lazy dog. Pack my box with five "
      "dozen liquor jugs. How vexingly quick daft zebras jump! Sphinx of "
      "black quartz, judge my vow.";
  const std::string inputs[] = {
      "Hello, e-paper!",
      "line one\nline two\n\nline four",
      long_paragraph,
      "Supercalifragilisticexpialidocious",
      std::string(300, 'W'),                 // one huge unbreakable word
      "caf\xc3\xa9 \xe2\x80\x9cquoted\xe2\x80\x9d \xe2\x80\x94 \xf0\x9f\x98\x80", // UTF-8 incl. emoji
      "bad \xff\xfe bytes \xc3",             // malformed UTF-8
      std::string(5000, 'x') + " " + std::string(5000, 'y'), // far too much text
  };
  for (const std::string &input : inputs) {
    BBox b = bounds(render_text(r, input));
    CHECK(b.count > 0);
    CHECK(b.minX >= 2 && b.minY >= 2 && b.maxX <= W - 3 && b.maxY <= H - 3);
  }

  // A paragraph is shrunk until it fits, which means wrapped over many lines
  // that use up most of the screen height.
  BBox paragraph = bounds(render_text(r, long_paragraph));
  CHECK(paragraph.maxY - paragraph.minY > H / 2);

  // A long URL gets split across lines at a readable size rather than being
  // shrunk to a sliver to stay in one piece.
  BBox url = bounds(render_text(
      r, "See https://example.com/a/very/long/path/that/never/ends/at/all for details"));
  CHECK(url.maxY - url.minY > H / 3);

  // Bad configs are ConfigErrors, not crashes.
  for (const json &bad : {json::object(), json{{"text", 5}}, json{{"txt", "x"}},
                          json::array(), json("x"), json(nullptr),
                          json{{"text", "x"}, {"max_size", "big"}},
                          json{{"text", "x"}, {"max_size", nullptr}},
                          json{{"text", "x"}, {"max_size", true}}}) {
    bool threw = false;
    try {
      r.Render(bad, W, H);
    } catch (const ConfigError &) {
      threw = true;
    }
    CHECK(threw);
  }

  // Deterministic: same config, same pixels (the Frontend relies on this).
  CHECK(render_text(r, long_paragraph) == render_text(r, long_paragraph));
}


// --- Layout ----------------------------------------------------------------

static std::string base64_encode(const std::string &bytes) {
  static const char *alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (size_t i = 0; i < bytes.size(); i += 3) {
    unsigned n = static_cast<unsigned char>(bytes[i]) << 16;
    if (i + 1 < bytes.size()) n |= static_cast<unsigned char>(bytes[i + 1]) << 8;
    if (i + 2 < bytes.size()) n |= static_cast<unsigned char>(bytes[i + 2]);
    out += alphabet[(n >> 18) & 63];
    out += alphabet[(n >> 12) & 63];
    out += i + 1 < bytes.size() ? alphabet[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.size() ? alphabet[n & 63] : '=';
  }
  return out;
}

// A binary PBM from rows of '#' (black) and '.' (white).
static std::string make_p4(const std::vector<std::string> &rows) {
  std::string out = "P4\n" + std::to_string(rows[0].size()) + " " +
                    std::to_string(rows.size()) + "\n";
  for (const std::string &row : rows) {
    for (size_t x = 0; x < row.size(); x += 8) {
      unsigned char byte = 0;
      for (size_t bit = 0; bit < 8; ++bit) {
        if (x + bit < row.size() && row[x + bit] == '#') byte |= 0x80 >> bit;
      }
      out += static_cast<char>(byte);
    }
  }
  return out;
}

static bool at(const std::vector<bool> &bitmap, int x, int y) {
  return bitmap[y * W + x];
}

static int ink_in(const std::vector<bool> &bitmap, int x0, int y0, int x1, int y1) {
  int n = 0;
  for (int y = y0; y < y1; ++y)
    for (int x = x0; x < x1; ++x)
      if (at(bitmap, x, y)) ++n;
  return n;
}

static LayoutEnvironment fake_env() {
  setenv("TZ", "UTC", 1);
  tzset();
  return LayoutEnvironment{
      [] { return std::time_t(31554420); }, // 1971-01-01 05:07 UTC
      [] { return std::string("pihost"); },
      [] { return std::string("10.0.0.7"); },
  };
}

static std::vector<bool> render_layout(LayoutRenderer &r, const json &elements) {
  return r.Render(json{{"elements", elements}}, W, H);
}

// Message of the ConfigError `render` throws, or "" if it doesn't.
template <typename F> static std::string config_error(F render) {
  try {
    render();
  } catch (const ConfigError &e) {
    return e.what();
  }
  return "";
}

static void test_base64_and_pbm() {
  CHECK(base64::Decode("aGVsbG8=") == std::optional<std::string>("hello"));
  CHECK(base64::Decode("aGVsbG8") == std::optional<std::string>("hello"));   // padding optional
  CHECK(base64::Decode("aGVs\nbG8=") == std::optional<std::string>("hello")); // whitespace ignored
  CHECK(base64::Decode("") == std::optional<std::string>(""));
  CHECK(!base64::Decode("aGV$bG8="));
  CHECK(!base64::Decode("aGVsbG8=aGVs"));  // data after padding
  CHECK(!base64::Decode("a"));             // a lone sextet is not a byte

  auto p4 = Image::decode(make_p4({"#.#", ".#."}));
  CHECK(p4->getWidth() == 3 && p4->getHeight() == 2);
  CHECK(p4->getData() == (std::vector<bool>{true, false, true, false, true, false}));

  // ASCII PBM, including pixels written with no separators and a comment.
  auto p1 = Image::decode("P1\n# a comment\n3 2\n101\n0 1 0\n");
  CHECK(p1->getData() == p4->getData());

  for (const char *bad : {"", "P6\n1 1\n", "P4\n0 5\n", "P4\n99999 99999\n\x00", "P4\n8 2\n\xff",
                          "P1\n2 1\n1 2\n", "P1\n2 2\n1 1 1\n", "P4\n3"}) {
    bool threw = false;
    try {
      Image::decode(bad);
    } catch (const std::runtime_error &) {
      threw = true;
    }
    CHECK(threw);
  }
}

static void test_text_block_style() {
  Font font(std::string(PIPAPER_TEST_ASSETS) + "/font.ttf", 8);
  auto block = [&](const std::string &text, TextStyle style, int w = 100, int h = 40) {
    std::vector<bool> out = RenderTextBlock(font, text, w, h, style);
    BBox b;
    for (int y = 0; y < h; ++y)
      for (int x = 0; x < w; ++x)
        if (out[y * w + x]) {
          ++b.count;
          b.minX = std::min(b.minX, x); b.maxX = std::max(b.maxX, x);
          b.minY = std::min(b.minY, y); b.maxY = std::max(b.maxY, y);
        }
    return b;
  };

  TextStyle style;
  style.size = 16;
  style.align = HAlign::LEFT;
  style.valign = VAlign::TOP;
  BBox tl = block("Hi", style);
  CHECK(tl.count > 0 && tl.minX < 6 && tl.minY < 6);

  style.align = HAlign::RIGHT;
  style.valign = VAlign::BOTTOM;
  BBox br = block("Hi", style);
  CHECK(br.maxX > 100 - 8 && br.maxY > 40 - 10);

  style.align = HAlign::CENTER;
  style.valign = VAlign::MIDDLE;
  BBox mid = block("Hi", style);
  CHECK(mid.minX > tl.minX + 10 && mid.maxX < br.maxX - 10);

  // Fixed size means fixed: the same height whether or not there's room to grow.
  CHECK(block("Hi", style, 100, 40).maxY - block("Hi", style, 100, 40).minY ==
        block("Hi", style, 200, 120).maxY - block("Hi", style, 200, 120).minY);

  // Line spacing pushes a two-line block taller.
  style.valign = VAlign::TOP;
  BBox tight = block("A\nB", style, 100, 100);
  style.lineSpacing = 10;
  BBox loose = block("A\nB", style, 100, 100);
  CHECK(loose.maxY > tight.maxY + 5);
  style.lineSpacing = 0;

  // Too much text for the height: clipped to the lines that fit, ellipsis marks it.
  std::string many = "one two three four five six seven eight nine ten eleven twelve thirteen";
  style.size = 16;
  BBox clipped = block(many, style, 100, 40);
  CHECK(clipped.count > 0 && clipped.maxY < 40);
  style.overflow = Overflow::ELLIPSIS;
  BBox dots = block(many, style, 100, 40);
  CHECK(dots.count > clipped.count);          // the dots are extra ink
  CHECK(dots.maxX <= 99 && dots.maxY < 40);   // and still inside the area

  // Empty areas are fine.
  CHECK(RenderTextBlock(font, "x", 0, 10, style).empty());
  CHECK(RenderTextBlock(font, "x", 10, -3, style).empty());
}

static void test_layout_geometry() {
  LayoutRenderer r(PIPAPER_TEST_ASSETS, fake_env());

  // Empty layout: a blank screen.
  CHECK(bounds(render_layout(r, json::array())).count == 0);

  // A filled rect covers exactly its box.
  auto rect = render_layout(r, {{{"type", "rect"}, {"x", 10}, {"y", 20}, {"w", 30}, {"h", 15}, {"fill", true}}});
  CHECK(bounds(rect).count == 30 * 15);
  CHECK(at(rect, 10, 20) && at(rect, 39, 34) && !at(rect, 40, 34) && !at(rect, 39, 35));

  // An unfilled rect is a 1px outline by default; border sets the thickness.
  auto outline = render_layout(r, {{{"type", "rect"}, {"x", 0}, {"y", 0}, {"w", 10}, {"h", 10}}});
  CHECK(bounds(outline).count == 36);
  auto thick = render_layout(r, {{{"type", "rect"}, {"w", 10}, {"h", 10}, {"border", 2}}});
  CHECK(bounds(thick).count == 100 - 36);

  // Omitted size and "fill" both run to the far edge.
  auto filled = render_layout(r, {{{"type", "rect"}, {"x", 100}, {"y", 100}, {"fill", true}}});
  CHECK(bounds(filled).count == (W - 100) * (H - 100));
  CHECK(render_layout(r, {{{"type", "rect"}, {"x", 100}, {"y", 100}, {"w", "fill"}, {"h", "fill"}, {"fill", true}}}) == filled);

  // Negative coordinates count from the far edge: flush right and flush bottom.
  auto corner = render_layout(r, {{{"type", "rect"}, {"x", -20}, {"y", -10}, {"w", 20}, {"h", 10}, {"fill", true}}});
  CHECK(at(corner, W - 1, H - 1) && at(corner, W - 20, H - 10) && !at(corner, W - 21, H - 1));
  CHECK(bounds(corner).count == 200);
  auto cornerFill = render_layout(r, {{{"type", "rect"}, {"x", -20}, {"y", -10}, {"fill", true}}});
  CHECK(cornerFill == corner);

  // Boxes hanging off the screen are clipped, not rejected.
  auto off = render_layout(r, {{{"type", "rect"}, {"x", W - 5}, {"y", H - 5}, {"w", 50}, {"h", 50}, {"fill", true}}});
  CHECK(bounds(off).count == 25);
  CHECK(bounds(render_layout(r, {{{"type", "rect"}, {"x", 5}, {"w", 0}, {"h", 5}, {"fill", true}}})).count == 0);

  // Later elements paint over earlier ones: a black box, then a white-filled one.
  auto layered = render_layout(r, json::array({
      {{"type", "rect"}, {"w", 50}, {"h", 50}, {"fill", true}},
      {{"type", "rect"}, {"x", 10}, {"y", 10}, {"w", 10}, {"h", 10}, {"fill", true}, {"invert", true}},
  }));
  CHECK(bounds(layered).count == 2500 - 100);
  CHECK(!at(layered, 15, 15) && at(layered, 9, 9));

  // Blend modes, with a black 20x20 square underneath a 10x10 box at (10,10)
  // whose own contents are a filled-then-inverted (so, white) box.
  json under = {{"type", "rect"}, {"w", 20}, {"h", 20}, {"fill", true}};
  auto blended = [&](const json &blend) {
    json top = {{"type", "rect"}, {"x", 10}, {"y", 10}, {"w", 20}, {"h", 20}, {"fill", true}};
    if (!blend.is_null()) top["blend"] = blend;
    return render_layout(r, json::array({under, top}));
  };
  CHECK(bounds(blended(nullptr)).count == 400 + 400 - 100);   // over: union
  CHECK(bounds(blended("replace")).count == 400 + 400 - 100); // black on black is the same
  auto xored = blended("xor");
  CHECK(bounds(xored).count == 400 + 400 - 200);              // overlap cancels
  CHECK(!at(xored, 15, 15) && at(xored, 5, 5) && at(xored, 25, 25));

  // Invert makes the box opaque by default: white text on black needs the black actually drawn.
  auto inverted = render_layout(r, {{{"type", "text"}, {"x", 0}, {"y", 0}, {"w", 100}, {"h", 30}, {"text", "Hi"}, {"invert", true}}});
  CHECK(ink_in(inverted, 0, 0, 100, 30) > 100 * 30 / 2);
  CHECK(bounds(inverted).maxX < 100 && bounds(inverted).maxY < 30);
  // ...unless blend says otherwise.
  auto invOver = render_layout(r, {{{"type", "text"}, {"w", 100}, {"h", 30}, {"text", "Hi"}, {"invert", true}, {"blend", "over"}}});
  CHECK(ink_in(invOver, 0, 0, 100, 30) > 100 * 30 / 2);

  // Lines: horizontal, vertical, diagonal, thick, white, and edge-relative.
  auto hline = render_layout(r, {{{"type", "line"}, {"x1", 10}, {"y1", 5}, {"x2", 59}, {"y2", 5}}});
  CHECK(bounds(hline).count == 50 && at(hline, 10, 5) && at(hline, 59, 5));
  auto vline = render_layout(r, {{{"type", "line"}, {"x1", 5}, {"y1", 0}, {"x2", 5}, {"y2", -1}}});
  CHECK(bounds(vline).count == H);
  auto diag = render_layout(r, {{{"type", "line"}, {"x1", 0}, {"y1", 0}, {"x2", 40}, {"y2", 40}}});
  CHECK(bounds(diag).count == 41 && at(diag, 20, 20));
  auto reversed = render_layout(r, {{{"type", "line"}, {"x1", 40}, {"y1", 40}, {"x2", 0}, {"y2", 0}}});
  CHECK(reversed == diag);
  auto fat = render_layout(r, {{{"type", "line"}, {"x1", 10}, {"y1", 10}, {"x2", 30}, {"y2", 10}, {"thickness", 4}}});
  CHECK(bounds(fat).maxY - bounds(fat).minY == 3);
  auto erase = render_layout(r, json::array({
      {{"type", "rect"}, {"w", 50}, {"h", 50}, {"fill", true}},
      {{"type", "line"}, {"x1", 0}, {"y1", 10}, {"x2", 49}, {"y2", 10}, {"color", "white"}},
  }));
  CHECK(bounds(erase).count == 2500 - 50);
}

static void test_layout_text() {
  LayoutRenderer r(PIPAPER_TEST_ASSETS, fake_env());
  auto text = [&](json extra) {
    json e = {{"type", "text"}, {"x", 20}, {"y", 20}, {"w", 100}, {"h", 40}};
    e.update(extra);
    return render_layout(r, json::array({e}));
  };

  // Text never leaves its box, however much of it there is.
  const std::string lots = "The quick brown fox jumps over the lazy dog. Pack my box with five dozen liquor jugs. ";
  for (const json &extra : {json{{"text", lots + lots}}, json{{"text", lots}, {"size", 30}},
                            json{{"text", "WWWWWWWWWWWWWWWWWWWWWWWWWWWW"}, {"size", 20}},
                            json{{"text", lots}, {"size", 12}, {"overflow", "ellipsis"}}}) {
    BBox b = bounds(text(extra));
    CHECK(b.count > 0);
    CHECK(b.minX >= 20 && b.maxX < 120 && b.minY >= 20 && b.maxY < 60);
  }

  // Alignment moves ink within the box.
  BBox left = bounds(text({{"text", "Hi"}, {"size", 16}, {"align", "left"}}));
  BBox right = bounds(text({{"text", "Hi"}, {"size", 16}, {"align", "right"}}));
  CHECK(left.minX < 24 && right.maxX > 115);
  BBox top = bounds(text({{"text", "Hi"}, {"size", 16}, {"valign", "top"}}));
  BBox bottom = bounds(text({{"text", "Hi"}, {"size", 16}, {"valign", "bottom"}}));
  CHECK(bottom.minY > top.minY + 10);

  // Padding and border shrink the room for text; the border itself is drawn.
  BBox padded = bounds(text({{"text", lots}, {"padding", 10}}));
  CHECK(padded.minX >= 30 && padded.maxX < 110 && padded.minY >= 30 && padded.maxY < 50);
  auto bordered = text({{"text", "Hi"}, {"border", 1}, {"padding", 2}});
  CHECK(at(bordered, 20, 20) && at(bordered, 119, 59) && !at(bordered, 21, 21));

  // Size: fit-to-box by default, capped by max_size, or fixed.
  int autoH = ink_height(text({{"text", "Hi"}}));
  CHECK(ink_height(text({{"text", "Hi"}, {"max_size", 12}})) < autoH);
  CHECK(text({{"text", "Hi"}, {"size", "fit"}}) == text({{"text", "Hi"}}));
  CHECK(ink_height(text({{"text", "Hi"}, {"size", 30}})) > ink_height(text({{"text", "Hi"}, {"size", 12}})));

  // Placeholders resolve at render time; doubled braces are literal.
  CHECK(text({{"text", "{time}"}}) == text({{"text", "05:07"}}));
  CHECK(text({{"text", "{date}"}}) == text({{"text", "1971-01-01"}}));
  CHECK(text({{"text", "{hostname} {ip}"}}) == text({{"text", "pihost 10.0.0.7"}}));
  CHECK(text({{"text", "{{time}}"}}) != text({{"text", "{time}"}})); // literal braces, not the time
  CHECK(bounds(text({{"text", "{{x}}"}})).count > 0);

  // Fonts other than the default are looked up by name in the assets dir.
  CHECK(text({{"text", "Hi"}, {"font", "font"}}) == text({{"text", "Hi"}}));
  CHECK(!config_error([&] { text({{"text", "Hi"}, {"font", "nope"}}); }).empty());
  CHECK(!config_error([&] { text({{"text", "Hi"}, {"font", "../font"}}); }).empty());
  CHECK(!config_error([&] { text({{"text", "Hi"}, {"font", ""}}); }).empty());
}

static void test_layout_images() {
  LayoutRenderer r(PIPAPER_TEST_ASSETS, fake_env());
  // A 3x2 image: black on the left, a white column, black on the right.
  const std::string pbm = base64_encode(make_p4({"#.#", "#.#"}));
  auto image = [&](json extra) {
    json e = {{"type", "image"}, {"pbm", pbm}};
    e.update(extra);
    return render_layout(r, json::array({e}));
  };

  // No size: the box is the image, drawn at its corner.
  auto plain = image({{"x", 10}, {"y", 20}});
  CHECK(bounds(plain).count == 4);
  CHECK(at(plain, 10, 20) && !at(plain, 11, 20) && at(plain, 12, 21));

  // Scaling is whole-pixel.
  auto scaled = image({{"x", 10}, {"y", 20}, {"scale", 3}});
  CHECK(bounds(scaled).count == 4 * 9);
  CHECK(at(scaled, 10, 20) && at(scaled, 12, 22) && !at(scaled, 13, 20) && at(scaled, 16, 25));

  // Placed inside a larger box by align/valign (centered unless told otherwise).
  auto centered = image({{"x", 0}, {"y", 0}, {"w", 21}, {"h", 10}});
  CHECK(at(centered, 9, 4) && at(centered, 11, 5) && bounds(centered).count == 4);
  auto corner = image({{"x", 0}, {"y", 0}, {"w", 21}, {"h", 10}, {"align", "right"}, {"valign", "bottom"}});
  CHECK(at(corner, 18, 8) && at(corner, 20, 9));
  auto topleft = image({{"w", 21}, {"h", 10}, {"align", "left"}, {"valign", "top"}});
  CHECK(at(topleft, 0, 0) && at(topleft, 2, 1) && bounds(topleft).count == 4);

  // A box smaller than the image crops it.
  auto cropped = image({{"w", 2}, {"h", 1}, {"align", "left"}, {"valign", "top"}});
  CHECK(bounds(cropped).count == 1 && at(cropped, 0, 0));

  // Border and padding grow the automatic box and push the image in.
  auto framed = image({{"x", 10}, {"y", 10}, {"border", 1}, {"padding", 2}});
  CHECK(at(framed, 10, 10) && at(framed, 10 + 3 + 6 - 1, 10 + 2 + 6 - 1)); // frame corners: 9x8 box
  CHECK(at(framed, 13, 13) && !at(framed, 14, 13));

  // Invert flips the box, so the white column becomes ink.
  auto inv = image({{"x", 10}, {"y", 10}, {"invert", true}});
  CHECK(bounds(inv).count == 2 && at(inv, 11, 10) && at(inv, 11, 11));

  // Built-in assets work too.
  auto logo = render_layout(r, {{{"type", "image"}, {"asset", "logo.pbm"}}});
  CHECK(bounds(logo).count > 100);
  auto logoImage = Image::read(std::string(PIPAPER_TEST_ASSETS) + "/logo.pbm");
  CHECK(bounds(logo).maxX < logoImage->getWidth() && bounds(logo).maxY < logoImage->getHeight());

  // Bad images are ConfigErrors that say which element.
  for (const json &bad : {json{{"type", "image"}},                                    // no source
                          json{{"type", "image"}, {"pbm", pbm}, {"asset", "logo.pbm"}}, // two sources
                          json{{"type", "image"}, {"pbm", "!!!"}},                      // not base64
                          json{{"type", "image"}, {"pbm", base64_encode("P4\n8 8\n")}}, // truncated
                          json{{"type", "image"}, {"pbm", base64_encode("GIF89a")}},
                          json{{"type", "image"}, {"asset", "missing.pbm"}},
                          json{{"type", "image"}, {"asset", "../assets/logo.pbm"}},
                          json{{"type", "image"}, {"asset", "/etc/passwd"}},
                          json{{"type", "image"}, {"asset", "font.ttf"}},
                          json{{"type", "image"}, {"pbm", pbm}, {"scale", 0}},
                          json{{"type", "image"}, {"pbm", pbm}, {"scale", 100}}}) {
    CHECK(config_error([&] { render_layout(r, json::array({json{{"type", "rect"}}, bad})); })
              .rfind("elements[1] (image): ", 0) == 0);
  }
}

static void test_layout_validation() {
  LayoutRenderer r(PIPAPER_TEST_ASSETS, fake_env());

  // Each of these must be rejected, whole, with the offending element named.
  struct Case { json elements; std::string expect; };
  const Case cases[] = {
      {{json{{"type", "blob"}}}, "elements[0] (blob): unknown element type"},
      {{json{{"x", 1}}}, "elements[0]: missing required field \"type\""},
      {{json{{"type", 5}}}, "\"type\" must be a string"},
      {{json("text")}, "elements[0]: must be an object"},
      {{json{{"type", "text"}}}, "elements[0] (text): missing required field \"text\""},
      {{json{{"type", "text"}, {"text", 5}}}, "\"text\" must be a string"},
      {{json{{"type", "text"}, {"text", "x"}, {"algin", "left"}}}, "unknown field \"algin\""},
      {{json{{"type", "text"}, {"text", "x"}, {"align", "middle"}}}, "\"align\" must be one of"},
      {{json{{"type", "text"}, {"text", "x"}, {"valign", "center"}}}, "\"valign\" must be one of"},
      {{json{{"type", "text"}, {"text", "x"}, {"size", 2}}}, "\"size\" must be between"},
      {{json{{"type", "text"}, {"text", "x"}, {"size", "big"}}}, "\"size\" must be a number"},
      {{json{{"type", "text"}, {"text", "x"}, {"size", 12}, {"max_size", 20}}}, "\"max_size\" only applies"},
      {{json{{"type", "text"}, {"text", "x"}, {"max_size", "x"}}}, "\"max_size\" must be a number"},
      {{json{{"type", "text"}, {"text", "x"}, {"w", "wide"}}}, "\"w\" must be a number or \"fill\""},
      {{json{{"type", "text"}, {"text", "x"}, {"w", -5}}}, "\"w\" must be between"},
      {{json{{"type", "text"}, {"text", "x"}, {"x", 1e9}}}, "\"x\" must be between"},
      {{json{{"type", "text"}, {"text", "x"}, {"x", "3"}}}, "\"x\" must be a number"},
      {{json{{"type", "text"}, {"text", "x"}, {"padding", -1}}}, "\"padding\" must be between"},
      {{json{{"type", "text"}, {"text", "x"}, {"invert", "yes"}}}, "\"invert\" must be true or false"},
      {{json{{"type", "text"}, {"text", "x"}, {"blend", "add"}}}, "\"blend\" must be one of"},
      {{json{{"type", "text"}, {"text", "x"}, {"overflow", "scroll"}}}, "\"overflow\" must be one of"},
      {{json{{"type", "text"}, {"text", "{nope}"}}}, "unknown placeholder {nope}"},
      {{json{{"type", "text"}, {"text", "oops {time"}}}, "unterminated {"},
      {{json{{"type", "text"}, {"text", "oops }"}}}, "unmatched }"},
      {{json{{"type", "rect"}, {"fill", 1}}}, "\"fill\" must be true or false"},
      {{json{{"type", "rect"}, {"text", "x"}}}, "unknown field \"text\""},
      {{json{{"type", "line"}, {"x1", 0}, {"y1", 0}, {"x2", 5}}}, "missing required field \"y2\""},
      {{json{{"type", "line"}, {"x1", 0}, {"y1", 0}, {"x2", 5}, {"y2", 5}, {"thickness", 0}}}, "\"thickness\" must be between"},
      {{json{{"type", "line"}, {"x1", 0}, {"y1", 0}, {"x2", 5}, {"y2", 5}, {"color", "red"}}}, "\"color\" must be one of"},
      // The bad element is reported by its position, after good ones.
      {{json{{"type", "rect"}}, json{{"type", "rect"}}, json{{"type", "oops"}}}, "elements[2] (oops): unknown element type"},
  };
  for (const Case &c : cases) {
    std::string err = config_error([&] { render_layout(r, c.elements); });
    if (err.find(c.expect) == std::string::npos) {
      ++failures;
      std::cerr << "expected a ConfigError containing: " << c.expect << "\n   got: "
                << (err.empty() ? "(no error)" : err) << std::endl;
    }
  }

  // Top-level problems.
  for (const json &bad : {json::object(), json::array(), json("x"), json(nullptr),
                          json{{"elements", "no"}}, json{{"elements", json::object()}},
                          json{{"elements", json::array()}, {"extra", 1}},
                          json{{"elements", json::array()}, {"debug", "yes"}}}) {
    CHECK(!config_error([&] { r.Render(bad, W, H); }).empty());
  }
  json tooMany = json::array();
  for (int i = 0; i < 101; ++i) tooMany.push_back({{"type", "rect"}});
  CHECK(!config_error([&] { render_layout(r, tooMany); }).empty());
  tooMany.erase(tooMany.begin());
  CHECK(config_error([&] { render_layout(r, tooMany); }).empty());

  // Debug mode outlines each box (XOR), so an empty box shows up and a filled one gets a hole-free edge.
  json box = {{"type", "text"}, {"text", ""}, {"x", 10}, {"y", 10}, {"w", 20}, {"h", 10}};
  auto debugged = r.Render(json{{"elements", json::array({box})}, {"debug", true}}, W, H);
  CHECK(bounds(debugged).count == 2 * 20 + 2 * 8);
  CHECK(at(debugged, 10, 10) && at(debugged, 29, 19));

  // Deterministic, like every renderer.
  json many = json::array({box, {{"type", "line"}, {"x1", 0}, {"y1", 0}, {"x2", 99}, {"y2", 50}}});
  CHECK(render_layout(r, many) == render_layout(r, many));
}

// A clock-driven layout changes pixels with no config change.
static void test_layout_clock() {
  std::time_t now = 31554420;
  LayoutEnvironment env = fake_env();
  env.now = [&] { return now; };
  LayoutRenderer r(PIPAPER_TEST_ASSETS, env);
  json elements = json::array({{{"type", "text"}, {"text", "{time}"}}});
  auto before = render_layout(r, elements);
  now += 30;  // same minute
  CHECK(render_layout(r, elements) == before);
  now += 60;  // next minute
  CHECK(render_layout(r, elements) != before);
}

// The real environment produces something drawable.
static void test_layout_system_environment() {
  LayoutRenderer r(PIPAPER_TEST_ASSETS);
  CHECK(bounds(render_layout(r, {{{"type", "text"}, {"text", "{hostname} {ip} {date} {time}"}}})).count > 0);
}

// Writes the way the controller is meant to: temp file then rename, so a
// reader never sees a half-written file.
static void write_config(const fs::path &path, const std::string &contents) {
  fs::path tmp = path;
  tmp += ".tmp";
  {
    std::ofstream out(tmp);
    out << contents;
  }
  fs::rename(tmp, path);
}

static void test_frontend() {
  char dirTemplate[] = "/tmp/pipaper-test-XXXXXX";
  const char *dir = mkdtemp(dirTemplate);
  CHECK(dir != nullptr);
  if (!dir) return;
  fs::path config = fs::path(dir) / "config.json";

  int presented = 0;
  std::vector<bool> shown;
  bool failPresent = false;
  Frontend frontend(config.string(), PIPAPER_TEST_ASSETS, W, H,
                    [&](const std::vector<bool> &bitmap) {
                      if (failPresent) throw std::runtime_error("spi exploded");
                      ++presented;
                      shown = bitmap;
                    });

  // No config yet: nothing drawn.
  CHECK(!frontend.Step());
  CHECK(presented == 0);

  // First valid config draws.
  write_config(config, R"({"type": "TEXT", "config": {"text": "hello"}})");
  CHECK(frontend.Step());
  CHECK(presented == 1);
  CHECK(bounds(shown).count > 0);
  std::vector<bool> hello = shown;

  // Polling an unchanged config doesn't redraw.
  CHECK(!frontend.Step());
  CHECK(!frontend.Step());
  CHECK(presented == 1);

  // Rewriting the same content (new mtime/inode) still doesn't redraw.
  write_config(config, R"({ "type":"TEXT", "config":{"text":"hello"} })");
  CHECK(!frontend.Step());
  CHECK(presented == 1);

  // New text redraws.
  write_config(config, R"({"type": "TEXT", "config": {"text": "goodbye"}})");
  CHECK(frontend.Step());
  CHECK(presented == 2);
  CHECK(shown != hello);

  // Every flavour of bad config is ignored and leaves the display alone.
  std::vector<bool> goodbye = shown;
  const char *bad_configs[] = {
      "",                                              // empty
      "{\"type\": \"TEXT\", \"config\": {\"te",        // half-written
      "not json at all",
      "[1, 2, 3]",
      R"({"config": {"text": "x"}})",                  // no type
      R"({"type": 7, "config": {"text": "x"}})",       // type not a string
      R"({"type": "SPARKLES", "config": {}})",         // unknown type
      R"({"type": "TEXT", "config": {}})",             // renderer rejects config
      R"({"type": "TEXT", "config": {"text": 12}})",
      R"({"type": "TEXT"})",                           // no config at all
  };
  for (const char *bad : bad_configs) {
    write_config(config, bad);
    CHECK(!frontend.Step());
    CHECK(presented == 2);
    CHECK(shown == goodbye);
  }

  // A good config after the bad ones recovers (and redraws only if different).
  write_config(config, R"({"type": "TEXT", "config": {"text": "goodbye"}})");
  CHECK(!frontend.Step());   // identical to what's on screen
  write_config(config, R"({"type": "TEXT", "config": {"text": "back again"}})");
  CHECK(frontend.Step());
  CHECK(presented == 3);

  // If showing the bitmap fails, the next poll tries again.
  write_config(config, R"({"type": "TEXT", "config": {"text": "retry me"}})");
  failPresent = true;
  CHECK(!frontend.Step());
  CHECK(presented == 3);
  failPresent = false;
  CHECK(frontend.Step());
  CHECK(presented == 4);

  // A LAYOUT config goes through the same poll/diff/redraw cycle.
  write_config(config, R"({"type": "LAYOUT", "config": {"elements": [
      {"type": "rect", "x": 5, "y": 5, "w": 40, "h": 20, "fill": true}]}})");
  CHECK(frontend.Step());
  CHECK(presented == 5);
  CHECK(bounds(shown).count == 40 * 20);
  CHECK(!frontend.Step());
  std::vector<bool> layoutShown = shown;
  write_config(config, R"({"type": "LAYOUT", "config": {"elements": [{"type": "rect", "w": "huge"}]}})");
  CHECK(!frontend.Step());                 // one bad element rejects the lot...
  CHECK(shown == layoutShown && presented == 5); // ...and the old screen stays up
  write_config(config, R"({"type": "LAYOUT", "config": {}})");
  CHECK(!frontend.Step());
  CHECK(presented == 5);

  fs::remove_all(dir);
}

int main() {
  test_type_names();
  test_text_renderer();
  test_base64_and_pbm();
  test_text_block_style();
  test_layout_geometry();
  test_layout_text();
  test_layout_images();
  test_layout_validation();
  test_layout_clock();
  test_layout_system_environment();
  test_frontend();

  if (failures) {
    std::cerr << failures << " check(s) failed" << std::endl;
    return 1;
  }
  std::cout << "all tests passed" << std::endl;
  return 0;
}
