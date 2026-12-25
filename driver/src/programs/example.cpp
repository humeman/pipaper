#include "../epd2in13v4.hpp"
#include "../font.hpp"
#include "../image.hpp"
#include <chrono>
#include <iostream>
#include <thread>
#include <vector>

int main_example() {
  std::cout << "Initializing display driver..." << std::endl;

  try {
    EPD2In13V4 display(270);
    display.Invert(true);

    std::cout << "Display dimensions (logic): " << display.GetWidth() << "x"
              << display.GetHeight() << std::endl;

    std::cout << "Clearing display..." << std::endl;
    display.Clear();

    std::cout << "Loading image from test.pbm..." << std::endl;
    auto img = Image::read("test.pbm");

    std::vector<bool> buffer(display.GetWidth() * display.GetHeight(), false);

    std::cout << "Drawing image to buffer..." << std::endl;
    // Draw the image at X=10, Y=10 onto the buffer
    img->Draw(buffer, display.GetWidth(), display.GetHeight(), 10, 10);

    std::cout << "Drawing text to buffer..." << std::endl;
    Font font("font.ttf", 26.0f);
    font.DrawText(buffer, display.GetWidth(), display.GetHeight(), 10, 100,
                  "Hello, Rotation!");

    std::cout << "Writing buffer to display..." << std::endl;
    display.Display(buffer);

    std::this_thread::sleep_for(std::chrono::seconds(5));

    display.Clear();

    std::cout << "Putting display to sleep." << std::endl;
    display.Sleep();

    std::cout << "Done." << std::endl;
  } catch (const std::exception &e) {
    std::cerr << "Error: " << e.what() << std::endl;
    return 1;
  }

  return 0;
}
