#ifndef BASE64_HPP
#define BASE64_HPP

#include <optional>
#include <string>

namespace base64 {

/**
 * @brief Decodes standard-alphabet base64 (RFC 4648 section 4).
 *
 * Whitespace is ignored and trailing '=' padding is optional.
 *
 * @return the decoded bytes, or nullopt if the text isn't valid base64.
 */
inline std::optional<std::string> Decode(const std::string& text) {
    std::string out;
    unsigned buffer = 0;
    int bits = 0;
    size_t padding = 0;

    for (char c : text) {
        unsigned value;
        if (c >= 'A' && c <= 'Z') value = c - 'A';
        else if (c >= 'a' && c <= 'z') value = c - 'a' + 26;
        else if (c >= '0' && c <= '9') value = c - '0' + 52;
        else if (c == '+') value = 62;
        else if (c == '/') value = 63;
        else if (c == '=') { ++padding; continue; }
        else if (c == ' ' || c == '\t' || c == '\r' || c == '\n') continue;
        else return std::nullopt;

        if (padding > 0) return std::nullopt; // data after padding

        buffer = (buffer << 6) | value;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            out += static_cast<char>((buffer >> bits) & 0xFF);
        }
    }

    // A lone leftover sextet can't encode a whole byte, and padding can't exceed 2.
    if (bits >= 6 || padding > 2) return std::nullopt;
    return out;
}

} // namespace base64

#endif // BASE64_HPP
