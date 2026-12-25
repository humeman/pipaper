// Renders a config file to a PBM image without touching any hardware, using
// the same Frontend the driver runs. Handy for checking a layout off the Pi.
//
//   preview config.json [out.pbm]
//
// Assets come from $PIPAPER_ASSETS_DIR (default "assets").

#include "../epd2in13v4.hpp"
#include "../frontend.hpp"
#include <cstdlib>
#include <fstream>
#include <iostream>

int main(int argc, char **argv) {
  if (argc < 2 || argc > 3) {
    std::cerr << "usage: " << argv[0] << " config.json [out.pbm]" << std::endl;
    return 2;
  }
  std::string out_path = argc == 3 ? argv[2] : "preview.pbm";

  const char *assets = std::getenv("PIPAPER_ASSETS_DIR");
  std::string assets_dir = (assets && *assets) ? assets : "assets";

  // Same logical (rotated 270) size the driver uses.
  const int width = EPD2In13V4::HEIGHT;
  const int height = EPD2In13V4::WIDTH;

  try {
    bool drew = false;
    Frontend frontend(argv[1], assets_dir, width, height,
                      [&](const std::vector<bool> &bitmap) {
                        std::ofstream out(out_path);
                        out << "P1\n" << width << " " << height << "\n";
                        for (int y = 0; y < height; ++y) {
                          for (int x = 0; x < width; ++x) {
                            out << (bitmap[y * width + x] ? '1' : '0') << ' ';
                          }
                          out << '\n';
                        }
                        drew = true;
                      });
    frontend.Step();
    if (!drew) {
      return 1; // Frontend already logged why
    }
    std::cerr << "wrote " << out_path << " (" << width << "x" << height << ")" << std::endl;
  } catch (const std::exception &e) {
    std::cerr << "fatal: " << e.what() << std::endl;
    return 1;
  }
  return 0;
}
