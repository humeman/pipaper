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
    load(filename);
}

void PbmImage::load(const std::string& filename) {
    std::ifstream file(filename, std::ios::binary);
    if (!file.is_open()) {
        throw std::runtime_error("Could not open PBM file: " + filename);
    }

    auto skipWhitespaceAndComments = [&file]() {
        char ch;
        while (file.get(ch)) {
            if (ch == '#') {
                // Skip comment line
                while (file.get(ch) && ch != '\n' && ch != '\r') {}
            } else if (!std::isspace(ch)) {
                // Put back the non-whitespace char and return
                file.unget();
                break;
            }
        }
    };

    std::string magic;
    file >> magic;
    if (magic != "P1" && magic != "P4") {
        throw std::runtime_error("Invalid PBM magic number: " + magic);
    }

    skipWhitespaceAndComments();
    file >> width;
    skipWhitespaceAndComments();
    file >> height;

    // After height, there is exactly one whitespace character before data begins
    char ch;
    file.get(ch); 
    if (!std::isspace(ch)) {
        throw std::runtime_error("Expected whitespace after height in PBM file.");
    }

    data.resize(width * height);

    if (magic == "P1") { // ASCII PBM
        for (int i = 0; i < width * height; ++i) {
            skipWhitespaceAndComments();
            int pixel;
            file >> pixel;
            data[i] = (pixel != 0);
        }
    } else if (magic == "P4") { // Binary PBM
        int dataIndex = 0;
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
                        dataIndex++;
                    }
                }
            }
        }
    }

    file.close();
}
