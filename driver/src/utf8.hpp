#ifndef UTF8_HPP
#define UTF8_HPP

#include <cstddef>
#include <string>

namespace utf8 {

constexpr char32_t REPLACEMENT = 0xFFFD;

/**
 * @brief Decodes the codepoint starting at text[i] and advances i past it.
 *
 * Malformed input (stray continuation bytes, truncated or overlong sequences,
 * surrogates) yields U+FFFD and consumes a single byte, so callers always make
 * progress and never read out of bounds.
 */
inline char32_t Next(const std::string& text, size_t& i) {
    unsigned char lead = static_cast<unsigned char>(text[i]);
    if (lead < 0x80) {
        ++i;
        return lead;
    }

    int extra;
    char32_t cp;
    char32_t min;
    if ((lead & 0xE0) == 0xC0) {
        extra = 1; cp = lead & 0x1F; min = 0x80;
    } else if ((lead & 0xF0) == 0xE0) {
        extra = 2; cp = lead & 0x0F; min = 0x800;
    } else if ((lead & 0xF8) == 0xF0) {
        extra = 3; cp = lead & 0x07; min = 0x10000;
    } else {
        ++i;
        return REPLACEMENT;
    }

    if (i + extra >= text.size()) { // truncated sequence
        ++i;
        return REPLACEMENT;
    }
    for (int k = 1; k <= extra; ++k) {
        unsigned char cont = static_cast<unsigned char>(text[i + k]);
        if ((cont & 0xC0) != 0x80) {
            ++i;
            return REPLACEMENT;
        }
        cp = (cp << 6) | (cont & 0x3F);
    }
    if (cp < min || cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) {
        ++i;
        return REPLACEMENT;
    }
    i += extra + 1;
    return cp;
}

} // namespace utf8

#endif // UTF8_HPP
