#include "image.hpp"
#include <fstream>
#include <sstream>
#include <stdexcept>
#include <cctype>
#include <memory>

std::unique_ptr<Image> Image::read(const std::string& filename) {
    // Currently we only support PBM images. We could read the first line
    // to determine the magic number, but since we only have PbmImage, 
    // we'll just attempt to load it as PBM.
    
    // In the future, read magic number here and switch based on it.
    std::ifstream file(filename);
    if (!file.is_open()) {
        throw std::runtime_error("Could not open file: " + filename);
    }
    
    std::string magic;
    file >> magic;
    file.close();

    if (magic == "P1" || magic == "P4") {
        return std::make_unique<PbmImage>(filename);
    } else {
        throw std::runtime_error("Unsupported image format. Magic number: " + magic);
    }
}

std::unique_ptr<Image> Image::decode(const std::string& bytes) {
    std::istringstream stream(bytes);
    std::string magic;
    stream >> magic;
    if (magic != "P1" && magic != "P4") {
        throw std::runtime_error("Unsupported image format (only PBM, P1 or P4)");
    }
    stream.clear();
    stream.seekg(0);
    return std::make_unique<PbmImage>(stream);
}

void Image::Draw(std::vector<bool>& buffer, int bufferWidth, int bufferHeight, int x, int y) const {
    const std::vector<bool>& imgData = getData();
    int imgWidth = getWidth();
    int imgHeight = getHeight();

    for (int iy = 0; iy < imgHeight; ++iy) {
        int by = y + iy;
        if (by < 0 || by >= bufferHeight) continue;

        for (int ix = 0; ix < imgWidth; ++ix) {
            int bx = x + ix;
            if (bx < 0 || bx >= bufferWidth) continue;

            buffer[by * bufferWidth + bx] = imgData[iy * imgWidth + ix];
        }
    }
}

// ---------------------------------------------------------
// PbmImage implementation
// ---------------------------------------------------------

PbmImage::PbmImage(const std::string& filename) : width(0), height(0) {
    std::ifstream file(filename, std::ios::binary);
    if (!file.is_open()) {
        throw std::runtime_error("Could not open PBM file: " + filename);
    }
    load(file);
}

PbmImage::PbmImage(std::istream& stream) : width(0), height(0) {
    load(stream);
}

namespace {

// Largest PBM we will decode. The display is a few hundred pixels across, so
// this only exists to stop a bogus header from asking for gigabytes.
constexpr int MAX_PBM_DIMENSION = 4096;
constexpr long MAX_PBM_PIXELS = 1L << 20;

// Skips whitespace and '#' comments, leaving the next real character unread.
void SkipWhitespaceAndComments(std::istream& in) {
    char ch;
    while (in.get(ch)) {
        if (ch == '#') {
            while (in.get(ch) && ch != '\n' && ch != '\r') {}
        } else if (!std::isspace(static_cast<unsigned char>(ch))) {
            in.unget();
            break;
        }
    }
}

} // namespace

void PbmImage::load(std::istream& file) {
    std::string magic;
    file >> magic;
    if (magic != "P1" && magic != "P4") {
        throw std::runtime_error("Invalid PBM magic number: " + magic);
    }

    SkipWhitespaceAndComments(file);
    file >> width;
    SkipWhitespaceAndComments(file);
    file >> height;
    if (!file || width <= 0 || height <= 0 || width > MAX_PBM_DIMENSION ||
        height > MAX_PBM_DIMENSION || static_cast<long>(width) * height > MAX_PBM_PIXELS) {
        throw std::runtime_error("Invalid PBM dimensions");
    }

    // After height, there is exactly one whitespace character before data begins
    char ch;
    if (!file.get(ch) || !std::isspace(static_cast<unsigned char>(ch))) {
        throw std::runtime_error("Expected whitespace after height in PBM file.");
    }

    data.assign(static_cast<size_t>(width) * height, false);

    if (magic == "P1") { // ASCII PBM: one '0'/'1' per pixel, separators optional
        for (size_t i = 0; i < data.size(); ++i) {
            SkipWhitespaceAndComments(file);
            if (!file.get(ch) || (ch != '0' && ch != '1')) {
                throw std::runtime_error("Bad or missing pixel in ASCII PBM pixel data.");
            }
            data[i] = (ch == '1');
        }
    } else { // P4: Binary PBM, rows padded to whole bytes
        int rowBytes = (width + 7) / 8;

        for (int y = 0; y < height; ++y) {
            for (int b = 0; b < rowBytes; ++b) {
                if (!file.get(ch)) {
                    throw std::runtime_error("Unexpected end of file reading binary PBM pixel data.");
                }
                for (int bit = 7; bit >= 0; --bit) {
                    int x = b * 8 + (7 - bit);
                    if (x < width) {
                        data[y * width + x] = ((ch >> bit) & 1) != 0;
                    }
                }
            }
        }
    }
}
