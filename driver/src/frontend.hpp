#ifndef FRONTEND_HPP
#define FRONTEND_HPP

#include "renderer.hpp"
#include <functional>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <vector>

/**
 * @brief Decides what the display shows, by polling a JSON config file.
 *
 * The config file looks like:
 *
 *     {"type": "TEXT", "config": {"text": "hello"}}
 *
 * "type" names a RendererType and "config" is handed to that renderer as-is.
 * Each Step() reads the file, renders it, and hands the bitmap to the present
 * callback only if it differs from the last bitmap that was presented.
 *
 * Anything wrong with the config (missing file, half-written JSON, unknown
 * type, bad renderer config) is logged and otherwise ignored, so whatever was
 * last drawn stays on the display until a valid config shows up.
 *
 * The frontend knows nothing about hardware: the caller supplies the
 * `present` callback, which keeps this testable off the Pi.
 */
class Frontend {
public:
    /// Called with a width * height bitmap (true = black) that should be shown.
    using Present = std::function<void(const std::vector<bool>&)>;

    /**
     * @param configPath JSON config file to poll.
     * @param assetsDir Directory with font.ttf etc., passed to the renderers.
     * @param width Width of the bitmaps to render.
     * @param height Height of the bitmaps to render.
     * @param present Shows a bitmap on the display.
     * @throws std::runtime_error if a renderer's assets can't be loaded.
     */
    Frontend(std::string configPath, const std::string& assetsDir, int width, int height, Present present);

    /**
     * @brief Runs one poll iteration.
     * @return true if the display was redrawn.
     */
    bool Step();

private:
    std::string configPath_;
    int width_;
    int height_;
    Present present_;
    std::map<RendererType, std::unique_ptr<Renderer>> renderers_;

    std::optional<std::vector<bool>> lastPresented_;
    std::string lastError_;   // so a persistent problem is logged once, not every poll

    std::vector<bool> RenderConfigFile();
};

#endif // FRONTEND_HPP
