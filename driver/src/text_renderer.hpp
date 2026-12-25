#ifndef TEXT_RENDERER_HPP
#define TEXT_RENDERER_HPP

#include "font.hpp"
#include "renderer.hpp"
#include <optional>

enum class HAlign { LEFT, CENTER, RIGHT };
enum class VAlign { TOP, MIDDLE, BOTTOM };

/// What to do with text that doesn't fit its area even at the smallest/fixed size.
enum class Overflow {
    CLIP,      ///< draw the lines that fit and drop the rest
    ELLIPSIS,  ///< same, but end the last line with "..."
};

struct TextStyle {
    /// Fixed font size in pixels; nullopt means "the largest size that fits, up to maxSize".
    std::optional<int> size;
    /// Largest size to try when `size` is unset. Values below 8 are treated as 8;
    /// the area height is the ceiling. Fractions are rounded down.
    double maxSize = 24;
    HAlign align = HAlign::CENTER;
    VAlign valign = VAlign::MIDDLE;
    /// Extra pixels between lines (may be negative).
    int lineSpacing = 0;
    Overflow overflow = Overflow::CLIP;
};

/**
 * @brief Lays out text inside a width x height area and returns its pixels.
 *
 * Wraps on words (newlines are kept as line breaks), then picks the font size:
 * the fixed `style.size`, or the largest up to `style.maxSize` at which the
 * whole text fits. Words stay whole unless that would shrink fitted text below
 * 12px, in which case a word wider than the area is split across lines.
 *
 * Nothing is drawn outside the area: text that doesn't fit is cut per
 * `style.overflow`.
 *
 * @param font Its size is changed by this call.
 * @return width * height pixels, row-major, true = black. Empty if the area is.
 */
std::vector<bool> RenderTextBlock(Font& font, const std::string& text, int width, int height,
                                  const TextStyle& style);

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
