#include "text_renderer.hpp"
#include "utf8.hpp"
#include <algorithm>
#include <nlohmann/json.hpp>
#include <optional>

namespace {

constexpr int MARGIN = 4;      // blank pixels the standalone TEXT renderer keeps around the text
constexpr int MIN_SIZE = 8;    // smallest font size we will shrink to
constexpr int DEFAULT_MAX_SIZE = 24; // largest size unless the config says otherwise
constexpr const char* ELLIPSIS = "...";
// Keeping every word whole isn't worth text smaller than this; split long
// words (URLs, paths, ...) across lines instead.
constexpr int MIN_WHOLE_WORD_SIZE = 12;

struct Wrapped {
    std::vector<std::string> lines;
    bool brokeWord = false;    // a word was wider than a line and got split
};

struct Layout {
    int size;
    std::vector<std::string> lines;
};

// Pixels from the top of one line to the top of the next.
int LineStep(const Font& font, int lineSpacing) {
    return std::max(1, font.LineHeight() + lineSpacing);
}

int BlockHeight(size_t lines, int lineHeight, int step) {
    return lines == 0 ? 0 : static_cast<int>(lines - 1) * step + lineHeight;
}

// Cuts `line` back until "..." fits after it, then appends the dots.
void AppendEllipsis(const Font& font, std::string& line, int maxWidth) {
    auto dropLastCodepoint = [&line]() {
        size_t i = line.size() - 1;
        while (i > 0 && (static_cast<unsigned char>(line[i]) & 0xC0) == 0x80) --i;
        line.erase(i);
    };
    while (!line.empty() && font.MeasureText(line + ELLIPSIS) > maxWidth) {
        dropLastCodepoint();
    }
    while (!line.empty() && line.back() == ' ') line.pop_back();
    line += ELLIPSIS;
}

// Keeps only the lines that fit `availH` (always at least one), marking the cut.
void CutToHeight(const Font& font, std::vector<std::string>& lines, int availW, int availH,
                 int lineSpacing, Overflow overflow) {
    const int step = LineStep(font, lineSpacing);
    const size_t maxLines = static_cast<size_t>(std::max(1, (availH + step - font.LineHeight()) / step));
    if (lines.size() <= maxLines) return;

    lines.resize(maxLines);
    if (overflow == Overflow::ELLIPSIS) {
        AppendEllipsis(font, lines.back(), availW);
    }
}

std::vector<std::string> SplitWords(const std::string& paragraph) {
    std::vector<std::string> words;
    std::string current;
    for (char c : paragraph) {
        if (c == ' ' || c == '\t' || c == '\r') {
            if (!current.empty()) {
                words.push_back(std::move(current));
                current.clear();
            }
        } else {
            current += c;
        }
    }
    if (!current.empty()) {
        words.push_back(std::move(current));
    }
    return words;
}

// Splits a too-wide word into pieces that each fit. Completed pieces go into
// `lines`; the final partial piece is returned so following words can join it.
std::string HardBreak(const Font& font, const std::string& word, int maxWidth,
                      std::vector<std::string>& lines) {
    std::string chunk;
    size_t i = 0;
    while (i < word.size()) {
        size_t start = i;
        utf8::Next(word, i);
        std::string cp = word.substr(start, i - start);
        // Always take at least one codepoint per piece so we make progress.
        if (!chunk.empty() && font.MeasureText(chunk + cp) > maxWidth) {
            lines.push_back(std::move(chunk));
            chunk.clear();
        }
        chunk += cp;
    }
    return chunk;
}

Wrapped Wrap(const Font& font, const std::string& text, int maxWidth) {
    Wrapped out;

    size_t pos = 0;
    while (true) {
        size_t nl = text.find('\n', pos);
        std::string paragraph = text.substr(pos, nl == std::string::npos ? std::string::npos : nl - pos);

        std::vector<std::string> words = SplitWords(paragraph);
        if (words.empty()) {
            out.lines.emplace_back(); // blank line
        } else {
            std::string line;
            for (const std::string& word : words) {
                std::string candidate = line.empty() ? word : line + " " + word;
                if (font.MeasureText(candidate) <= maxWidth) {
                    line = std::move(candidate);
                    continue;
                }

                if (!line.empty()) {
                    out.lines.push_back(std::move(line));
                    line.clear();
                }
                if (font.MeasureText(word) <= maxWidth) {
                    line = word;
                } else {
                    out.brokeWord = true;
                    line = HardBreak(font, word, maxWidth, out.lines);
                }
            }
            if (!line.empty()) {
                out.lines.push_back(std::move(line));
            }
        }

        if (nl == std::string::npos) break;
        pos = nl + 1;
    }

    return out;
}

} // namespace

std::vector<bool> RenderTextBlock(Font& font, const std::string& text, int width, int height,
                                  const TextStyle& style) {
    std::vector<bool> bitmap(static_cast<size_t>(std::max(0, width)) * std::max(0, height), false);
    if (width <= 0 || height <= 0) {
        return bitmap;
    }

    Layout layout;
    if (style.size) {
        // Fixed size: wrap at that size and cut whatever doesn't fit.
        font.SetSize(static_cast<float>(*style.size));
        layout = Layout{*style.size, Wrap(font, text, width).lines};
        CutToHeight(font, layout.lines, width, height, style.lineSpacing, style.overflow);
    } else {
        // Optional max_size: the largest font size to try. Sizes below the
        // minimum are raised to it, and the area height is the real ceiling.
        int maxSize = style.maxSize >= height ? height : static_cast<int>(style.maxSize);
        maxSize = std::max(MIN_SIZE, std::min(maxSize, height));

        // Largest size at which everything fits, both with every word kept whole
        // and (separately) when a too-wide word may be split across lines.
        std::optional<Layout> fits;
        std::optional<Layout> fitsWithBrokenWord;
        for (int size = maxSize; size >= MIN_SIZE && !fits; --size) {
            font.SetSize(static_cast<float>(size));
            int lineHeight = font.LineHeight();
            if (lineHeight <= 0) continue;
            int step = LineStep(font, style.lineSpacing);

            Wrapped wrapped = Wrap(font, text, width);
            if (BlockHeight(wrapped.lines.size(), lineHeight, step) > height) continue;

            if (!wrapped.brokeWord) {
                fits = Layout{size, std::move(wrapped.lines)};
            } else if (!fitsWithBrokenWord) {
                fitsWithBrokenWord = Layout{size, std::move(wrapped.lines)};
            }
        }

        if (fits && (fits->size >= MIN_WHOLE_WORD_SIZE || !fitsWithBrokenWord)) {
            layout = std::move(*fits);
        } else if (fitsWithBrokenWord) {
            layout = std::move(*fitsWithBrokenWord);
        } else {
            // Too much text even at the smallest size: draw what fits.
            font.SetSize(static_cast<float>(MIN_SIZE));
            layout = Layout{MIN_SIZE, Wrap(font, text, width).lines};
            CutToHeight(font, layout.lines, width, height, style.lineSpacing, style.overflow);
        }
    }

    font.SetSize(static_cast<float>(layout.size));
    const int lineHeight = font.LineHeight();
    const int step = LineStep(font, style.lineSpacing);
    const int blockHeight = BlockHeight(layout.lines.size(), lineHeight, step);

    int y = 0;
    switch (style.valign) {
        case VAlign::TOP: break;
        case VAlign::MIDDLE: y = std::max(0, (height - blockHeight) / 2); break;
        case VAlign::BOTTOM: y = std::max(0, height - blockHeight); break;
    }

    for (const std::string& line : layout.lines) {
        if (!line.empty()) {
            const int slack = std::max(0, width - font.MeasureText(line));
            int x = 0;
            switch (style.align) {
                case HAlign::LEFT: break;
                case HAlign::CENTER: x = slack / 2; break;
                case HAlign::RIGHT: x = slack; break;
            }
            font.DrawText(bitmap, width, height, x, y, line);
        }
        y += step;
    }
    return bitmap;
}

TextRenderer::TextRenderer(const std::string& fontPath) : font_(fontPath, MIN_SIZE) {}

std::vector<bool> TextRenderer::Render(const nlohmann::json& config, int width, int height) {
    auto textIt = config.is_object() ? config.find("text") : config.end();
    if (!config.is_object() || textIt == config.end() || !textIt->is_string()) {
        throw ConfigError("TEXT config needs a string field \"text\"");
    }
    const std::string text = textIt->get<std::string>();

    const int availW = width - 2 * MARGIN;
    const int availH = height - 2 * MARGIN;
    if (availW <= 0 || availH <= 0) {
        throw std::invalid_argument("Display too small to draw text");
    }

    TextStyle style;
    style.maxSize = DEFAULT_MAX_SIZE;
    auto maxSizeIt = config.find("max_size");
    if (maxSizeIt != config.end()) {
        if (!maxSizeIt->is_number()) {
            throw ConfigError("TEXT config field \"max_size\" must be a number");
        }
        style.maxSize = maxSizeIt->get<double>();
    }

    std::vector<bool> block = RenderTextBlock(font_, text, availW, availH, style);

    std::vector<bool> bitmap(static_cast<size_t>(width) * height, false);
    for (int y = 0; y < availH; ++y) {
        for (int x = 0; x < availW; ++x) {
            bitmap[static_cast<size_t>(y + MARGIN) * width + x + MARGIN] = block[static_cast<size_t>(y) * availW + x];
        }
    }
    return bitmap;
}
