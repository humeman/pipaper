#ifndef LAYOUT_RENDERER_HPP
#define LAYOUT_RENDERER_HPP

#include "font.hpp"
#include "renderer.hpp"
#include <ctime>
#include <functional>
#include <map>
#include <memory>

/**
 * @brief Where {time}, {date}, {hostname} and {ip} come from.
 *
 * A seam so tests can pin the clock and the network; production uses System().
 */
struct LayoutEnvironment {
    std::function<std::time_t()> now;
    std::function<std::string()> hostname;
    std::function<std::string()> ip;

    /// The real clock, hostname and first non-loopback IPv4 address.
    static LayoutEnvironment System();
};

/**
 * @brief Draws a list of positioned elements (text, images, rects, lines).
 *
 * Config: {"elements": [ ... ], "debug": false}
 *
 * Elements are drawn in order on a white screen, so later ones paint over
 * earlier ones. Each element that occupies a box (text, image, rect) takes:
 *
 *   x, y      top-left corner in pixels, default 0. Negative values count from
 *             the right/bottom edge (x = -60 is 60px in from the right edge).
 *   w, h      size in pixels, or "fill" to run to the screen edge. Default
 *             "fill", except images, which default to their own size.
 *   padding   blank pixels between border and content, default 0.
 *   border    border thickness in pixels, default 0 (rect: 1).
 *   invert    flip every pixel of the box (white on black). Default false.
 *   blend     how the box meets what is already there: "over" (only black
 *             pixels are drawn), "replace" (the whole box overwrites) or "xor".
 *             Default "over", or "replace" when invert is true.
 *
 * See README.md for the per-type fields. Any problem with any element rejects
 * the whole config, so a half-valid layout is never shown.
 */
class LayoutRenderer : public Renderer {
public:
    /**
     * @param assetsDir Contains font.ttf (loaded now, so a bad install fails
     *                  at startup), other fonts as NAME.ttf, and PBM images.
     * @throws std::runtime_error if font.ttf can't be loaded.
     */
    explicit LayoutRenderer(std::string assetsDir, LayoutEnvironment env = LayoutEnvironment::System());

    std::vector<bool> Render(const nlohmann::json& config, int width, int height) override;

private:
    std::string assetsDir_;
    LayoutEnvironment env_;
    std::map<std::string, std::unique_ptr<Font>> fonts_;

    Font& GetFont(const std::string& name);
};

#endif // LAYOUT_RENDERER_HPP
