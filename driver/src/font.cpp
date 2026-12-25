#include "font.hpp"
#include "utf8.hpp"
#include <fstream>
#include <stdexcept>

#define STB_TRUETYPE_IMPLEMENTATION
#include <stb/stb_truetype.h>

Font::Font(const std::string& filename, float size) : size(size) {
    std::ifstream file(filename, std::ios::binary | std::ios::ate);
    if (!file.is_open()) {
        throw std::runtime_error("Could not open font file: " + filename);
    }

    std::streamsize sizeInBytes = file.tellg();
    file.seekg(0, std::ios::beg);

    fontBuffer.resize(sizeInBytes);
    if (!file.read(reinterpret_cast<char*>(fontBuffer.data()), sizeInBytes)) {
        throw std::runtime_error("Could not read font file: " + filename);
    }

    fontInfo = new stbtt_fontinfo();
    if (!stbtt_InitFont(fontInfo, fontBuffer.data(), 0)) {
        delete fontInfo;
        throw std::runtime_error("Failed to initialize STB TrueType font.");
    }
}

Font::~Font() {
    delete fontInfo;
}

void Font::SetSize(float newSize) {
    size = newSize;
}

int Font::LineHeight() const {
    float scale = stbtt_ScaleForPixelHeight(fontInfo, size);

    int ascent, descent, lineGap;
    stbtt_GetFontVMetrics(fontInfo, &ascent, &descent, &lineGap);

    return static_cast<int>((ascent - descent + lineGap) * scale);
}

int Font::Advance(int cp, int next, float scale) const {
    int advanceX, leftSideBearing;
    stbtt_GetCodepointHMetrics(fontInfo, cp, &advanceX, &leftSideBearing);
    int advance = static_cast<int>(advanceX * scale);

    if (next >= 0) {
        advance += static_cast<int>(stbtt_GetCodepointKernAdvance(fontInfo, cp, next) * scale);
    }
    return advance;
}

int Font::MeasureText(const std::string& text) const {
    float scale = stbtt_ScaleForPixelHeight(fontInfo, size);

    int width = 0;
    size_t i = 0;
    while (i < text.size()) {
        int cp = static_cast<int>(utf8::Next(text, i));
        int next = -1;
        if (i < text.size()) {
            size_t peek = i;
            next = static_cast<int>(utf8::Next(text, peek));
        }
        width += Advance(cp, next, scale);
    }
    return width;
}

void Font::DrawText(std::vector<bool>& buffer, int bufferWidth, int bufferHeight, int x, int y, const std::string& text) const {
    float scale = stbtt_ScaleForPixelHeight(fontInfo, size);

    int ascent, descent, lineGap;
    stbtt_GetFontVMetrics(fontInfo, &ascent, &descent, &lineGap);

    ascent = ascent * scale;
    descent = descent * scale;

    int currentX = x;

    size_t i = 0;
    while (i < text.size()) {
        int charCode = static_cast<int>(utf8::Next(text, i));

        int w, h, xoff, yoff;
        // Rasterize character with the given scale
        unsigned char* bitmap = stbtt_GetCodepointBitmap(fontInfo, 0, scale, charCode, &w, &h, &xoff, &yoff);

        if (bitmap) {
            int drawX = currentX + xoff;
            int drawY = y + ascent + yoff;

            for (int r = 0; r < h; ++r) {
                for (int c = 0; c < w; ++c) {
                    if (bitmap[r * w + c] > 127) { // 8-bit coverage threshold
                        int bufX = drawX + c;
                        int bufY = drawY + r;

                        if (bufX >= 0 && bufX < bufferWidth && bufY >= 0 && bufY < bufferHeight) {
                            buffer[bufY * bufferWidth + bufX] = true;
                        }
                    }
                }
            }

            stbtt_FreeBitmap(bitmap, nullptr);
        }

        // Advance (with kerning against the following glyph, if any)
        int next = -1;
        if (i < text.size()) {
            size_t peek = i;
            next = static_cast<int>(utf8::Next(text, peek));
        }
        currentX += Advance(charCode, next, scale);
    }
}
