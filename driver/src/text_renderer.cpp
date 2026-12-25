#include "text_renderer.hpp"
#include "utf8.hpp"
#include <algorithm>
#include <nlohmann/json.hpp>
#include <optional>

namespace {

constexpr int MARGIN = 4;      // blank pixels kept around the text
constexpr int MIN_SIZE = 8;    // smallest font size we will shrink to
constexpr int DEFAULT_MAX_SIZE = 24; // largest size unless the config says otherwise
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

    // Optional "max_size": the largest font size to try. Sizes below the
    // minimum are raised to it, and the screen height is the real ceiling.
    int maxSize = DEFAULT_MAX_SIZE;
    auto maxSizeIt = config.find("max_size");
    if (maxSizeIt != config.end()) {
        if (!maxSizeIt->is_number()) {
            throw ConfigError("TEXT config field \"max_size\" must be a number");
        }
        double requested = maxSizeIt->get<double>();
        maxSize = requested >= availH ? availH : static_cast<int>(requested);
    }
    maxSize = std::max(MIN_SIZE, std::min(maxSize, availH));

    // Largest size at which everything fits, both with every word kept whole
    // and (separately) when a too-wide word may be split across lines.
    std::optional<Layout> fits;
    std::optional<Layout> fitsWithBrokenWord;
    for (int size = maxSize; size >= MIN_SIZE && !fits; --size) {
        font_.SetSize(static_cast<float>(size));
        int lineHeight = font_.LineHeight();
        if (lineHeight <= 0) continue;

        Wrapped wrapped = Wrap(font_, text, availW);
        if (static_cast<int>(wrapped.lines.size()) * lineHeight > availH) continue;

        if (!wrapped.brokeWord) {
            fits = Layout{size, std::move(wrapped.lines)};
        } else if (!fitsWithBrokenWord) {
            fitsWithBrokenWord = Layout{size, std::move(wrapped.lines)};
        }
    }

    Layout layout;
    if (fits && (fits->size >= MIN_WHOLE_WORD_SIZE || !fitsWithBrokenWord)) {
        layout = std::move(*fits);
    } else if (fitsWithBrokenWord) {
        layout = std::move(*fitsWithBrokenWord);
    } else {
        // Too much text even at the smallest size: draw what fits.
        font_.SetSize(static_cast<float>(MIN_SIZE));
        layout = Layout{MIN_SIZE, Wrap(font_, text, availW).lines};
        size_t maxLines = std::max(1, availH / std::max(1, font_.LineHeight()));
        if (layout.lines.size() > maxLines) {
            layout.lines.resize(maxLines);
        }
    }

    font_.SetSize(static_cast<float>(layout.size));
    const int lineHeight = font_.LineHeight();
    const int blockHeight = static_cast<int>(layout.lines.size()) * lineHeight;

    std::vector<bool> bitmap(static_cast<size_t>(width) * height, false);
    int y = MARGIN + std::max(0, (availH - blockHeight) / 2);
    for (const std::string& line : layout.lines) {
        if (!line.empty()) {
            int x = MARGIN + std::max(0, (availW - font_.MeasureText(line)) / 2);
            font_.DrawText(bitmap, width, height, x, y, line);
        }
        y += lineHeight;
    }
    return bitmap;
}
