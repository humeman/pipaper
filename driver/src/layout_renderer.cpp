#include "layout_renderer.hpp"
#include "base64.hpp"
#include "image.hpp"
#include "text_renderer.hpp"
#include <algorithm>
#include <arpa/inet.h>
#include <cctype>
#include <cmath>
#include <filesystem>
#include <ifaddrs.h>
#include <net/if.h>
#include <netinet/in.h>
#include <nlohmann/json.hpp>
#include <optional>
#include <set>
#include <stdexcept>
#include <unistd.h>

namespace {

using nlohmann::json;

constexpr int MAX_ELEMENTS = 100;
constexpr int MAX_COORD = 2000;       // bound on every coordinate and size
constexpr int MAX_INSET = 200;        // bound on padding and border
constexpr int MIN_FIXED_FONT_SIZE = 4;
constexpr int MAX_FIXED_FONT_SIZE = 500;
constexpr int MAX_IMAGE_SCALE = 16;
constexpr const char* DEFAULT_FONT = "font";

// --- Reading JSON ----------------------------------------------------------

std::string Quote(const std::string& key) {
    return "\"" + key + "\"";
}

int ToInt(const std::string& key, const json& value, int lo, int hi) {
    if (!value.is_number()) {
        throw ConfigError(Quote(key) + " must be a number");
    }
    // Fractions round down, like TEXT's max_size.
    double v = std::floor(value.get<double>());
    if (v < lo || v > hi) {
        throw ConfigError(Quote(key) + " must be between " + std::to_string(lo) + " and " + std::to_string(hi));
    }
    return static_cast<int>(v);
}

/// Reads fields off a JSON object, remembering which were read so that
/// RejectUnknown can flag typos like "algin".
class Fields {
public:
    explicit Fields(const json& object) : object_(object) {}

    const json* Raw(const std::string& key) {
        seen_.insert(key);
        auto it = object_.find(key);
        return it == object_.end() ? nullptr : &*it;
    }

    std::optional<int> Int(const std::string& key, int lo, int hi) {
        const json* v = Raw(key);
        return v ? std::optional<int>(ToInt(key, *v, lo, hi)) : std::nullopt;
    }

    std::optional<std::string> String(const std::string& key) {
        const json* v = Raw(key);
        if (!v) return std::nullopt;
        if (!v->is_string()) throw ConfigError(Quote(key) + " must be a string");
        return v->get<std::string>();
    }

    std::string RequiredString(const std::string& key) {
        std::optional<std::string> v = String(key);
        if (!v) throw ConfigError("missing required field " + Quote(key));
        return *v;
    }

    bool Bool(const std::string& key, bool fallback) {
        const json* v = Raw(key);
        if (!v) return fallback;
        if (!v->is_boolean()) throw ConfigError(Quote(key) + " must be true or false");
        return v->get<bool>();
    }

    int RequiredInt(const std::string& key, int lo, int hi) {
        std::optional<int> v = Int(key, lo, hi);
        if (!v) throw ConfigError("missing required field " + Quote(key));
        return *v;
    }

    /// One of `options`, returned as its index; `fallback` is an index too.
    size_t Choice(const std::string& key, size_t fallback, const std::vector<std::string>& options) {
        std::optional<std::string> v = String(key);
        if (!v) return fallback;
        for (size_t i = 0; i < options.size(); ++i) {
            if (*v == options[i]) return i;
        }
        std::string allowed;
        for (const std::string& option : options) {
            allowed += (allowed.empty() ? "" : ", ") + option;
        }
        throw ConfigError(Quote(key) + " must be one of: " + allowed);
    }

    void RejectUnknown() const {
        for (auto it = object_.begin(); it != object_.end(); ++it) {
            if (!seen_.count(it.key())) {
                throw ConfigError("unknown field " + Quote(it.key()));
            }
        }
    }

private:
    const json& object_;
    std::set<std::string> seen_;
};

// --- Geometry --------------------------------------------------------------

/// A size that is either a number of pixels or "fill" (to the screen edge).
struct Dim {
    bool fill = false;
    int pixels = 0;
};

std::optional<Dim> ReadDim(Fields& fields, const std::string& key) {
    const json* v = fields.Raw(key);
    if (!v) return std::nullopt;
    if (v->is_string()) {
        if (v->get<std::string>() != "fill") {
            throw ConfigError(Quote(key) + " must be a number or \"fill\"");
        }
        return Dim{true, 0};
    }
    return Dim{false, ToInt(key, *v, 0, MAX_COORD)};
}

struct Rect {
    int x, y, w, h;
};

// Negative coordinates count from the far edge.
int ResolveStart(int v, int extent) {
    return v < 0 ? extent + v : v;
}

int ResolveExtent(const std::optional<Dim>& dim, int start, int screenExtent,
                  std::optional<int> intrinsic) {
    if (dim && !dim->fill) return dim->pixels;
    if (!dim && intrinsic) return *intrinsic;
    return std::max(0, screenExtent - start);
}

// --- Canvas ----------------------------------------------------------------

enum class Blend { OVER, REPLACE, XOR };

struct Canvas {
    int width;
    int height;
    std::vector<bool> pixels;

    Canvas(int w, int h) : width(w), height(h), pixels(static_cast<size_t>(w) * h, false) {}

    void Set(int x, int y, bool value) {
        if (x >= 0 && x < width && y >= 0 && y < height) {
            pixels[static_cast<size_t>(y) * width + x] = value;
        }
    }

    void Flip(int x, int y) {
        if (x >= 0 && x < width && y >= 0 && y < height) {
            pixels[static_cast<size_t>(y) * width + x] = !pixels[static_cast<size_t>(y) * width + x];
        }
    }

    /// Draws a w x h bitmap with its top-left at (x, y); whatever is off screen is dropped.
    void Blit(const std::vector<bool>& bitmap, const Rect& at, Blend blend) {
        for (int row = 0; row < at.h; ++row) {
            int y = at.y + row;
            if (y < 0 || y >= height) continue;
            for (int col = 0; col < at.w; ++col) {
                int x = at.x + col;
                if (x < 0 || x >= width) continue;
                bool v = bitmap[static_cast<size_t>(row) * at.w + col];
                size_t i = static_cast<size_t>(y) * width + x;
                switch (blend) {
                    case Blend::OVER: pixels[i] = pixels[i] || v; break;
                    case Blend::REPLACE: pixels[i] = v; break;
                    case Blend::XOR: pixels[i] = pixels[i] != v; break;
                }
            }
        }
    }
};

// --- Placeholders ----------------------------------------------------------

std::string Strftime(std::time_t t, const char* format) {
    std::tm tm{};
    localtime_r(&t, &tm);
    char buffer[64];
    size_t n = std::strftime(buffer, sizeof buffer, format, &tm);
    return std::string(buffer, n);
}

/// Replaces {time}, {date}, {hostname} and {ip}; "{{" and "}}" are literal braces.
std::string ExpandPlaceholders(const std::string& text, const LayoutEnvironment& env) {
    std::string out;
    for (size_t i = 0; i < text.size(); ++i) {
        char c = text[i];
        bool doubled = i + 1 < text.size() && text[i + 1] == c;
        if (c == '{' && doubled) {
            out += '{';
            ++i;
        } else if (c == '}' && doubled) {
            out += '}';
            ++i;
        } else if (c == '}') {
            throw ConfigError("unmatched } in text (write }} for a literal brace)");
        } else if (c == '{') {
            size_t end = text.find('}', i);
            if (end == std::string::npos) {
                throw ConfigError("unterminated { in text (write {{ for a literal brace)");
            }
            std::string name = text.substr(i + 1, end - i - 1);
            if (name == "time") {
                out += Strftime(env.now(), "%H:%M");
            } else if (name == "date") {
                out += Strftime(env.now(), "%Y-%m-%d");
            } else if (name == "hostname") {
                out += env.hostname();
            } else if (name == "ip") {
                out += env.ip();
            } else {
                throw ConfigError("unknown placeholder {" + name + "} (known: time, date, hostname, ip)");
            }
            i = end;
        } else {
            out += c;
        }
    }
    return out;
}

bool IsFontName(const std::string& name) {
    return !name.empty() && std::all_of(name.begin(), name.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '-';
    });
}

// A bare file name ending in .pbm: no directories, no hidden files.
bool IsAssetName(const std::string& name) {
    static const std::string ext = ".pbm";
    if (name.size() <= ext.size() || name.compare(name.size() - ext.size(), ext.size(), ext) != 0) {
        return false;
    }
    return IsFontName(name.substr(0, name.size() - ext.size()));
}

// --- Drawing one layout ----------------------------------------------------

const std::vector<std::string> ALIGNS = {"left", "center", "right"};
const std::vector<std::string> VALIGNS = {"top", "middle", "bottom"};

/// Fields shared by every element that occupies a box.
struct BoxAttrs {
    int x = 0;
    int y = 0;
    std::optional<Dim> w;
    std::optional<Dim> h;
    int padding = 0;
    int border = 0;
    bool invert = false;
    Blend blend = Blend::OVER;

    int Inset() const { return border + padding; }
};

BoxAttrs ReadBox(Fields& f, int defaultBorder) {
    BoxAttrs a;
    a.x = f.Int("x", -MAX_COORD, MAX_COORD).value_or(0);
    a.y = f.Int("y", -MAX_COORD, MAX_COORD).value_or(0);
    a.w = ReadDim(f, "w");
    a.h = ReadDim(f, "h");
    a.padding = f.Int("padding", 0, MAX_INSET).value_or(0);
    a.border = f.Int("border", 0, MAX_INSET).value_or(defaultBorder);
    a.invert = f.Bool("invert", false);
    // An inverted box is opaque: white-on-black only means something if the black is really drawn.
    a.blend = static_cast<Blend>(f.Choice("blend", a.invert ? 1 : 0, {"over", "replace", "xor"}));
    return a;
}

class LayoutPass {
public:
    using FontLookup = std::function<Font&(const std::string&)>;

    LayoutPass(int width, int height, const std::string& assetsDir, const LayoutEnvironment& env,
               FontLookup fonts)
        : canvas_(width, height), assetsDir_(assetsDir), env_(env), fonts_(std::move(fonts)) {}

    std::vector<bool> Run(const json& config) {
        if (!config.is_object()) {
            throw ConfigError("LAYOUT config must be an object");
        }
        Fields top(config);
        const json* elements = top.Raw("elements");
        if (!elements || !elements->is_array()) {
            throw ConfigError("LAYOUT config needs an array field \"elements\"");
        }
        bool debug = top.Bool("debug", false);
        top.RejectUnknown();
        if (elements->size() > static_cast<size_t>(MAX_ELEMENTS)) {
            throw ConfigError("LAYOUT config has more than " + std::to_string(MAX_ELEMENTS) + " elements");
        }

        for (size_t i = 0; i < elements->size(); ++i) {
            const json& element = (*elements)[i];
            std::string label = "elements[" + std::to_string(i) + "]";
            try {
                DrawElement(element, label);
            } catch (const ConfigError& e) {
                throw ConfigError(label + ": " + e.what());
            }
        }

        if (debug) {
            for (const Rect& box : debugBoxes_) {
                DrawOutline(box);
            }
        }
        return std::move(canvas_.pixels);
    }

private:
    Canvas canvas_;
    const std::string& assetsDir_;
    const LayoutEnvironment& env_;
    FontLookup fonts_;
    std::vector<Rect> debugBoxes_;

    // How to fill a box: given the content size, returns that many pixels.
    using ContentFn = std::function<std::vector<bool>(int, int)>;

    void DrawElement(const json& element, std::string& label) {
        if (!element.is_object()) {
            throw ConfigError("must be an object");
        }
        Fields f(element);
        std::string type = f.RequiredString("type");
        label += " (" + type + ")";

        if (type == "text") {
            DrawTextElement(f);
        } else if (type == "image") {
            DrawImageElement(f);
        } else if (type == "rect") {
            DrawRectElement(f);
        } else if (type == "line") {
            DrawLineElement(f);
        } else {
            throw ConfigError("unknown element type \"" + type + "\" (known: text, image, rect, line)");
        }
    }

    void DrawTextElement(Fields& f) {
        BoxAttrs box = ReadBox(f, 0);
        std::string text = f.RequiredString("text");
        std::string fontName = f.String("font").value_or(DEFAULT_FONT);

        TextStyle style;
        bool fixedSize = false;
        if (const json* size = f.Raw("size")) {
            if (!(size->is_string() && size->get<std::string>() == "fit")) {
                style.size = ToInt("size", *size, MIN_FIXED_FONT_SIZE, MAX_FIXED_FONT_SIZE);
                fixedSize = true;
            }
        }
        if (const json* maxSize = f.Raw("max_size")) {
            if (fixedSize) {
                throw ConfigError("\"max_size\" only applies when \"size\" is \"fit\" (or left out)");
            }
            if (!maxSize->is_number()) {
                throw ConfigError("\"max_size\" must be a number");
            }
            style.maxSize = maxSize->get<double>();
        }
        style.align = static_cast<HAlign>(f.Choice("align", 1, ALIGNS));
        style.valign = static_cast<VAlign>(f.Choice("valign", 1, VALIGNS));
        style.lineSpacing = f.Int("line_spacing", -50, 200).value_or(0);
        style.overflow = static_cast<Overflow>(f.Choice("overflow", 0, {"clip", "ellipsis"}));
        f.RejectUnknown();

        text = ExpandPlaceholders(text, env_);
        Font& font = fonts_(fontName);

        DrawBox(box, std::nullopt, std::nullopt, false, [&](int w, int h) {
            return RenderTextBlock(font, text, w, h, style);
        });
    }

    void DrawImageElement(Fields& f) {
        BoxAttrs box = ReadBox(f, 0);
        std::optional<std::string> pbm = f.String("pbm");
        std::optional<std::string> asset = f.String("asset");
        int scale = f.Int("scale", 1, MAX_IMAGE_SCALE).value_or(1);
        HAlign align = static_cast<HAlign>(f.Choice("align", 1, ALIGNS));
        VAlign valign = static_cast<VAlign>(f.Choice("valign", 1, VALIGNS));
        f.RejectUnknown();

        if (pbm.has_value() == asset.has_value()) {
            throw ConfigError("an image needs exactly one of \"pbm\" (base64 PBM file) or \"asset\" (built-in .pbm name)");
        }

        std::unique_ptr<Image> image;
        if (pbm) {
            std::optional<std::string> bytes = base64::Decode(*pbm);
            if (!bytes) throw ConfigError("\"pbm\" is not valid base64");
            try {
                image = Image::decode(*bytes);
            } catch (const std::runtime_error& e) {
                throw ConfigError(std::string("\"pbm\" can't be read: ") + e.what());
            }
        } else {
            if (!IsAssetName(*asset)) {
                throw ConfigError("\"asset\" must be a plain file name ending in .pbm");
            }
            try {
                image = Image::read(assetsDir_ + "/" + *asset);
            } catch (const std::runtime_error& e) {
                throw ConfigError("asset \"" + *asset + "\" can't be loaded: " + e.what());
            }
        }

        const int iw = image->getWidth();
        const int ih = image->getHeight();
        const std::vector<bool>& data = image->getData();
        const int sw = iw * scale;
        const int sh = ih * scale;

        DrawBox(box, sw + 2 * box.Inset(), sh + 2 * box.Inset(), false, [&](int w, int h) {
            int offX = align == HAlign::LEFT ? 0 : align == HAlign::CENTER ? (w - sw) / 2 : w - sw;
            int offY = valign == VAlign::TOP ? 0 : valign == VAlign::MIDDLE ? (h - sh) / 2 : h - sh;
            std::vector<bool> out(static_cast<size_t>(w) * h, false);
            for (int y = 0; y < h; ++y) {
                int sy = y - offY;
                if (sy < 0 || sy >= sh) continue;
                for (int x = 0; x < w; ++x) {
                    int sx = x - offX;
                    if (sx < 0 || sx >= sw) continue;
                    out[static_cast<size_t>(y) * w + x] = data[static_cast<size_t>(sy / scale) * iw + sx / scale];
                }
            }
            return out;
        });
    }

    void DrawRectElement(Fields& f) {
        BoxAttrs box = ReadBox(f, 1);
        bool fill = f.Bool("fill", false);
        f.RejectUnknown();
        DrawBox(box, std::nullopt, std::nullopt, fill, nullptr);
    }

    void DrawLineElement(Fields& f) {
        int x1 = ResolveStart(f.RequiredInt("x1", -MAX_COORD, MAX_COORD), canvas_.width);
        int y1 = ResolveStart(f.RequiredInt("y1", -MAX_COORD, MAX_COORD), canvas_.height);
        int x2 = ResolveStart(f.RequiredInt("x2", -MAX_COORD, MAX_COORD), canvas_.width);
        int y2 = ResolveStart(f.RequiredInt("y2", -MAX_COORD, MAX_COORD), canvas_.height);
        int thickness = f.Int("thickness", 1, 50).value_or(1);
        bool black = f.Choice("color", 0, {"black", "white"}) == 0;
        f.RejectUnknown();

        // Bresenham, stamping a thickness x thickness square at each step.
        int dx = std::abs(x2 - x1), dy = -std::abs(y2 - y1);
        int sx = x1 < x2 ? 1 : -1, sy = y1 < y2 ? 1 : -1;
        int err = dx + dy;
        int x = x1, y = y1;
        while (true) {
            for (int oy = 0; oy < thickness; ++oy) {
                for (int ox = 0; ox < thickness; ++ox) {
                    canvas_.Set(x - thickness / 2 + ox, y - thickness / 2 + oy, black);
                }
            }
            if (x == x2 && y == y2) break;
            int e2 = 2 * err;
            if (e2 >= dy) { err += dy; x += sx; }
            if (e2 <= dx) { err += dx; y += sy; }
        }
    }

    /**
     * Resolves the box, draws border and content into a bitmap the size of the
     * box, inverts it if asked, and blends it onto the canvas.
     *
     * @param intrinsicW/H The size the box takes if w/h are left out; without
     *                     one, an omitted w/h means "fill".
     * @param fill Start from solid black instead of white.
     * @param content Draws inside the border and padding; may be null.
     */
    void DrawBox(const BoxAttrs& a, std::optional<int> intrinsicW, std::optional<int> intrinsicH,
                 bool fill, const ContentFn& content) {
        Rect r;
        r.x = ResolveStart(a.x, canvas_.width);
        r.y = ResolveStart(a.y, canvas_.height);
        r.w = ResolveExtent(a.w, r.x, canvas_.width, intrinsicW);
        r.h = ResolveExtent(a.h, r.y, canvas_.height, intrinsicH);
        debugBoxes_.push_back(r);
        if (r.w <= 0 || r.h <= 0) return;

        std::vector<bool> bitmap(static_cast<size_t>(r.w) * r.h, fill);

        if (a.border > 0) {
            for (int y = 0; y < r.h; ++y) {
                for (int x = 0; x < r.w; ++x) {
                    int edge = std::min(std::min(x, r.w - 1 - x), std::min(y, r.h - 1 - y));
                    if (edge < a.border) bitmap[static_cast<size_t>(y) * r.w + x] = true;
                }
            }
        }

        const int inset = a.Inset();
        const int cw = r.w - 2 * inset;
        const int ch = r.h - 2 * inset;
        if (content && cw > 0 && ch > 0) {
            std::vector<bool> inner = content(cw, ch);
            for (int y = 0; y < ch; ++y) {
                for (int x = 0; x < cw; ++x) {
                    if (inner[static_cast<size_t>(y) * cw + x]) {
                        bitmap[static_cast<size_t>(y + inset) * r.w + x + inset] = true;
                    }
                }
            }
        }

        if (a.invert) {
            bitmap.flip();
        }
        canvas_.Blit(bitmap, r, a.blend);
    }

    // One-pixel outline, XORed so it shows on both black and white.
    void DrawOutline(const Rect& r) {
        if (r.w <= 0 || r.h <= 0) return;
        for (int x = r.x; x < r.x + r.w; ++x) {
            canvas_.Flip(x, r.y);
            if (r.h > 1) canvas_.Flip(x, r.y + r.h - 1);
        }
        for (int y = r.y + 1; y < r.y + r.h - 1; ++y) {
            canvas_.Flip(r.x, y);
            if (r.w > 1) canvas_.Flip(r.x + r.w - 1, y);
        }
    }
};

std::string SystemHostname() {
    char buffer[256] = {};
    if (gethostname(buffer, sizeof buffer - 1) != 0) {
        return "unknown";
    }
    return buffer;
}

std::string SystemIp() {
    ifaddrs* list = nullptr;
    if (getifaddrs(&list) != 0) {
        return "no network";
    }
    std::string result = "no network";
    for (ifaddrs* entry = list; entry; entry = entry->ifa_next) {
        if (!entry->ifa_addr || entry->ifa_addr->sa_family != AF_INET) continue;
        if (!(entry->ifa_flags & IFF_UP) || (entry->ifa_flags & IFF_LOOPBACK)) continue;
        char buffer[INET_ADDRSTRLEN];
        auto* address = reinterpret_cast<sockaddr_in*>(entry->ifa_addr);
        if (inet_ntop(AF_INET, &address->sin_addr, buffer, sizeof buffer)) {
            result = buffer;
            break;
        }
    }
    freeifaddrs(list);
    return result;
}

} // namespace

LayoutEnvironment LayoutEnvironment::System() {
    return LayoutEnvironment{
        [] { return std::time(nullptr); },
        SystemHostname,
        SystemIp,
    };
}

LayoutRenderer::LayoutRenderer(std::string assetsDir, LayoutEnvironment env)
    : assetsDir_(std::move(assetsDir)), env_(std::move(env)) {
    // Load the default font now so a bad install fails at startup.
    fonts_[DEFAULT_FONT] = std::make_unique<Font>(assetsDir_ + "/" + DEFAULT_FONT + ".ttf", 8.0f);
}

Font& LayoutRenderer::GetFont(const std::string& name) {
    auto it = fonts_.find(name);
    if (it != fonts_.end()) {
        return *it->second;
    }
    std::string path = assetsDir_ + "/" + name + ".ttf";
    if (!IsFontName(name) || !std::filesystem::is_regular_file(path)) {
        throw ConfigError("unknown font \"" + name + "\" (fonts are NAME.ttf files in the assets directory)");
    }
    try {
        return *(fonts_[name] = std::make_unique<Font>(path, 8.0f));
    } catch (const std::runtime_error& e) {
        throw ConfigError("font \"" + name + "\" can't be loaded: " + e.what());
    }
}

std::vector<bool> LayoutRenderer::Render(const json& config, int width, int height) {
    LayoutPass pass(width, height, assetsDir_, env_, [this](const std::string& name) -> Font& {
        return GetFont(name);
    });
    return pass.Run(config);
}
