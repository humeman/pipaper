#ifndef FONT_HPP
#define FONT_HPP

#include <string>
#include <vector>

// Forward declaration to avoid including stb_truetype.h in the header
struct stbtt_fontinfo;

class Font {
public:
    /**
     * @brief Loads a TTF font and initializes it at a given vertical size.
     *
     * @param filename Path to the .ttf font file.
     * @param size Vertical size in pixels (e.g. 24.0f).
     */
    Font(const std::string& filename, float size);

    ~Font();

    // Owns a raw stbtt_fontinfo; copying would double free it.
    Font(const Font&) = delete;
    Font& operator=(const Font&) = delete;

    /**
     * @brief Changes the vertical size used by subsequent Measure/Draw calls.
     */
    void SetSize(float size);

    float GetSize() const { return size; }

    /**
     * @brief Distance in pixels between the tops of two consecutive lines of text.
     */
    int LineHeight() const;

    /**
     * @brief Width in pixels that DrawText would advance for this text (single line).
     *
     * Uses exactly the same per-glyph advance and kerning as DrawText, so a
     * string that measures as fitting will also draw as fitting.
     */
    int MeasureText(const std::string& text) const;

    /**
     * @brief Draws text onto a boolean pixel buffer (true = black, false = white).
     *
     * @param buffer The target pixel buffer.
     * @param bufferWidth The width of the target buffer.
     * @param bufferHeight The height of the target buffer.
     * @param x The top-left X position to draw the text.
     * @param y The top-left Y position to draw the text.
     * @param text The text string to render (UTF-8, single line).
     */
    void DrawText(std::vector<bool>& buffer, int bufferWidth, int bufferHeight, int x, int y, const std::string& text) const;

private:
    float size;
    std::vector<unsigned char> fontBuffer;
    stbtt_fontinfo* fontInfo;

    // Pixels to advance after drawing codepoint `cp`, including kerning against
    // `next` (pass a negative value when there is no following glyph).
    int Advance(int cp, int next, float scale) const;
};

#endif // FONT_HPP
