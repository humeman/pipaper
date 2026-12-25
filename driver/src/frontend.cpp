#include "frontend.hpp"
#include <fstream>
#include <iostream>
#include <nlohmann/json.hpp>
#include <sstream>

namespace {

// stderr is unbuffered, so lines reach journald immediately.
void Log(const std::string& message) {
    std::cerr << "pipaper: " << message << std::endl;
}

} // namespace

Frontend::Frontend(std::string configPath, const std::string& assetsDir, int width, int height, Present present)
    : configPath_(std::move(configPath)), width_(width), height_(height), present_(std::move(present)) {
    // Build every renderer up front so a bad install (missing font, ...) fails
    // at startup instead of the first time that renderer happens to be used.
    for (RendererType type : ALL_RENDERER_TYPES) {
        renderers_[type] = CreateRenderer(type, assetsDir);
    }
}

std::vector<bool> Frontend::RenderConfigFile() {
    std::ifstream file(configPath_);
    if (!file.is_open()) {
        throw std::runtime_error("can't open config file " + configPath_);
    }
    std::stringstream contents;
    contents << file.rdbuf();

    nlohmann::json doc = nlohmann::json::parse(contents.str());
    if (!doc.is_object()) {
        throw ConfigError("config file must contain a JSON object");
    }

    auto typeIt = doc.find("type");
    if (typeIt == doc.end() || !typeIt->is_string()) {
        throw ConfigError("config file needs a string field \"type\"");
    }
    std::optional<RendererType> type = ParseRendererType(typeIt->get<std::string>());
    if (!type) {
        throw ConfigError("unknown renderer type \"" + typeIt->get<std::string>() + "\"");
    }

    auto configIt = doc.find("config");
    nlohmann::json config = configIt == doc.end() ? nlohmann::json::object() : *configIt;

    std::vector<bool> bitmap = renderers_.at(*type)->Render(config, width_, height_);
    if (bitmap.size() != static_cast<size_t>(width_) * height_) {
        throw std::logic_error(std::string(RendererTypeName(*type)) + " renderer returned a bitmap of the wrong size");
    }
    return bitmap;
}

bool Frontend::Step() {
    try {
        std::vector<bool> bitmap = RenderConfigFile();

        lastError_.clear();
        if (lastPresented_ && *lastPresented_ == bitmap) {
            return false;
        }

        Log("display content changed, redrawing");
        present_(bitmap);
        lastPresented_ = std::move(bitmap);
        return true;
    } catch (const std::exception& e) {
        std::string message = e.what();
        if (message != lastError_) {
            Log("error: " + message);
            lastError_ = message;
        }
        return false;
    }
}
