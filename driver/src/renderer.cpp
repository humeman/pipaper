#include "renderer.hpp"
#include "layout_renderer.hpp"
#include "text_renderer.hpp"

const char* RendererTypeName(RendererType type) {
    // No default: the compiler warns here when a new RendererType is added.
    switch (type) {
        case RendererType::TEXT:
            return "TEXT";
        case RendererType::LAYOUT:
            return "LAYOUT";
    }
    return "UNKNOWN";
}

std::optional<RendererType> ParseRendererType(std::string_view name) {
    for (RendererType type : ALL_RENDERER_TYPES) {
        if (name == RendererTypeName(type)) {
            return type;
        }
    }
    return std::nullopt;
}

std::unique_ptr<Renderer> CreateRenderer(RendererType type, const std::string& assetsDir) {
    switch (type) {
        case RendererType::TEXT:
            return std::make_unique<TextRenderer>(assetsDir + "/font.ttf");
        case RendererType::LAYOUT:
            return std::make_unique<LayoutRenderer>(assetsDir);
    }
    throw std::invalid_argument("Unhandled renderer type");
}
