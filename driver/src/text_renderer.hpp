#ifndef TEXT_RENDERER_HPP
#define TEXT_RENDERER_HPP

#include "font.hpp"
#include "renderer.hpp"

/**
 * @brief Draws a block of text, wrapped and sized to fit the screen.
 *
 * Config: {"text": "...", "max_size": 24}
 *   text      required string.
 *   max_size  optional number, the largest font size in pixels (default 24).
 *             Values below 8 are treated as 8; the screen height is the ceiling.
 *
 * The text is wrapped on word boundaries (newlines are kept as line breaks) and
 * drawn centered. The font size is the largest, up to max_size, that fits the
 * whole text inside the screen margins. Words stay whole unless that would
 * shrink the text below 12px, in which case a word wider than the screen is
 * split across lines. If the text doesn't fit even at the smallest size (8px),
 * the lines that fit are drawn and the rest is cut off.
 */
class TextRenderer : public Renderer {
public:
    explicit TextRenderer(const std::string& fontPath);

    std::vector<bool> Render(const nlohmann::json& config, int width, int height) override;

private:
    Font font_;
};

#endif // TEXT_RENDERER_HPP
