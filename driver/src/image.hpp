#ifndef IMAGE_HPP
#define IMAGE_HPP

#include <istream>
#include <string>
#include <vector>
#include <memory>

/**
 * @brief Base class for images.
 */
class Image {
public:
    virtual ~Image() = default;

    /**
     * @brief Factory method that auto-detects the image type and loads it.
     * 
     * @param filename Path to the image file.
     * @return A unique_ptr to the loaded Image.
     */
    static std::unique_ptr<Image> read(const std::string& filename);

    /**
     * @brief Decodes an image held in memory (the bytes of a whole file).
     *
     * @throws std::runtime_error if the bytes aren't a valid PBM.
     */
    static std::unique_ptr<Image> decode(const std::string& bytes);

    virtual int getWidth() const = 0;
    virtual int getHeight() const = 0;
    virtual const std::vector<bool>& getData() const = 0;

    /**
     * @brief Draws the image onto a boolean pixel buffer.
     * 
     * @param buffer The target pixel buffer (usually WIDTH * HEIGHT elements).
     * @param bufferWidth The width of the target buffer.
     * @param bufferHeight The height of the target buffer.
     * @param x The top-left X position to draw the image.
     * @param y The top-left Y position to draw the image.
     */
    virtual void Draw(std::vector<bool>& buffer, int bufferWidth, int bufferHeight, int x, int y) const;
};

/**
 * @brief Represents a PBM (Portable Bitmap) image, supporting P1 (ASCII) and P4 (Binary).
 * 1 represents black, 0 represents white.
 */
class PbmImage : public Image {
public:
    PbmImage(const std::string& filename);
    explicit PbmImage(std::istream& stream);

    int getWidth() const override { return width; }
    int getHeight() const override { return height; }
    const std::vector<bool>& getData() const override { return data; }

private:
    int width;
    int height;
    std::vector<bool> data;

    void load(std::istream& stream);
};

#endif // IMAGE_HPP
