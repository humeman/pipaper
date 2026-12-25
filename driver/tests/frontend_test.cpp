// Plain-assert tests for the renderers and the Frontend's poll/diff/redraw
// behaviour. No test framework and no hardware needed.

#include "frontend.hpp"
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

  fs::remove_all(dir);
}

int main() {
  test_type_names();
  test_text_renderer();
  test_frontend();

  if (failures) {
    std::cerr << failures << " check(s) failed" << std::endl;
    return 1;
  }
  std::cout << "all tests passed" << std::endl;
  return 0;
}
