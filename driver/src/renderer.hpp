#ifndef RENDERER_HPP
#define RENDERER_HPP

#include <array>
#include <memory>
#include <nlohmann/json_fwd.hpp>
#include <optional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

/**
 * @brief Every kind of thing the display knows how to draw.
 *
 * The config file selects one of these by name (see RendererTypeName). To add a
 * renderer: add a value here and to ALL_RENDERER_TYPES, then handle it in
 * RendererTypeName and CreateRenderer (renderer.cpp).
 */
enum class RendererType {
    TEXT,   ///< one block of text filling the screen (see text_renderer.hpp)
    LAYOUT, ///< a list of positioned text/image/rect/line elements (see layout_renderer.hpp)
};

inline constexpr std::array<RendererType, 2> ALL_RENDERER_TYPES = {
    RendererType::TEXT,
    RendererType::LAYOUT,
};

/// The name used for this type in the JSON config (e.g. "TEXT").
const char* RendererTypeName(RendererType type);

/// Inverse of RendererTypeName; nullopt for unknown names.
std::optional<RendererType> ParseRendererType(std::string_view name);

/// Thrown by a renderer when the config it was handed is unusable.
class ConfigError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

/**
 * @brief Turns a JSON config into a finished bitmap.
 *
 * Renderers hold no display state: they are given a config and a size and
 * return pixels. They may be called every poll interval with an unchanged
 * config, so they should be cheap, and a renderer whose output depends on
 * outside state (a clock, say) is free to return different pixels for the same
 * config. The caller decides whether the display actually needs redrawing.
 */
class Renderer {
public:
    virtual ~Renderer() = default;

    /**
     * @brief Draws the given config.
     *
     * @param config The "config" object from the config file.
     * @param width Width of the bitmap to produce, in pixels.
     * @param height Height of the bitmap to produce, in pixels.
     * @return width * height pixels, row-major, true = black, false = white.
     * @throws ConfigError if the config is missing fields or has the wrong shape.
     */
    virtual std::vector<bool> Render(const nlohmann::json& config, int width, int height) = 0;
};

/**
 * @brief Builds the renderer for a type.
 *
 * @param assetsDir Directory containing font.ttf and any other assets.
 * @throws std::runtime_error if the renderer's assets can't be loaded.
 */
std::unique_ptr<Renderer> CreateRenderer(RendererType type, const std::string& assetsDir);

#endif // RENDERER_HPP
