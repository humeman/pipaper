#include "../epd2in13v4.hpp"
#include "../frontend.hpp"
#include <chrono>
#include <csignal>
#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>

#define CONFIG_PATH_ENV_VAR "PIPAPER_CONFIG"
#define CONFIG_PATH_DEFAULT "/opt/pipaper/config.json"
#define ASSETS_DIR_ENV_VAR "PIPAPER_ASSETS_DIR"
#define ASSETS_DIR_DEFAULT "/opt/pipaper/display/assets"

// A refresh takes ~2s, so polling much faster than this gains nothing.
static constexpr std::chrono::seconds POLL_INTERVAL(5);
static constexpr std::chrono::milliseconds STOP_CHECK_INTERVAL(100);

static constexpr int DISPLAY_ROTATION = 270;

static volatile std::sig_atomic_t stop_requested = 0;

static void on_signal(int) {
  stop_requested = 1;
}

static std::string env_or(const char *name, const char *fallback) {
  const char *value = std::getenv(name);
  if (!value || *value == '\0') {
    return fallback;
  }
  return value;
}

int main() {
  std::signal(SIGTERM, on_signal);
  std::signal(SIGINT, on_signal);

  try {
    std::string config_path = env_or(CONFIG_PATH_ENV_VAR, CONFIG_PATH_DEFAULT);
    std::string assets_dir = env_or(ASSETS_DIR_ENV_VAR, ASSETS_DIR_DEFAULT);
    std::cerr << "pipaper: config " << config_path << ", assets " << assets_dir << std::endl;

    EPD2In13V4 display(DISPLAY_ROTATION);
    // Leave the panel asleep between refreshes; it is woken only to draw.
    display.Sleep();

    Frontend frontend(config_path, assets_dir, display.GetWidth(), display.GetHeight(),
                      [&display](const std::vector<bool> &bitmap) {
                        display.Wake();
                        display.Display(bitmap);
                        display.Sleep();
                      });

    while (!stop_requested) {
      frontend.Step();

      for (auto waited = std::chrono::milliseconds(0);
           waited < POLL_INTERVAL && !stop_requested; waited += STOP_CHECK_INTERVAL) {
        std::this_thread::sleep_for(STOP_CHECK_INTERVAL);
      }
    }
    std::cerr << "pipaper: shutting down" << std::endl;
  } catch (const std::exception &e) {
    std::cerr << "pipaper: fatal: " << e.what() << std::endl;
    return 1;
  }

  return 0;
}
