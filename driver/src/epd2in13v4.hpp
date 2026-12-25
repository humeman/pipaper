#ifndef EPD2IN13V4_HPP
#define EPD2IN13V4_HPP

#include <cstdint>
#include <vector>

/**
 * @brief Driver class for the Waveshare 2.13inch e-Paper V4 Display (Black/White).
 * 
 * This class abstracts the low-level SPI and GPIO interactions using WiringPi,
 * providing a simple interface to initialize the display, write image buffers,
 * and manage power states.
 */
class EPD2In13V4 {
public:
    static const int WIDTH = 122;
    static const int HEIGHT = 250;

    /**
     * @brief Constructs the display driver and initializes the hardware.
     * 
     * @param rotation The rotation of the display in degrees (0, 90, 180, 270). Default is 0.
     * 
     * This sets up WiringPi using BCM GPIO numbering, configures the necessary
     * GPIO pins (RST, DC, CS, BUSY), starts the SPI interface, and sends the
     * initialization sequence to the e-Paper display.
     */
    EPD2In13V4(int rotation = 0);

    /**
     * @brief Destructor that puts the display to sleep before cleaning up.
     */
    ~EPD2In13V4();

    /**
     * @brief Gets the logical width of the display based on the current rotation.
     */
    int GetWidth() const;

    /**
     * @brief Gets the logical height of the display based on the current rotation.
     */
    int GetHeight() const;

    /**
     * @brief Clears the display to white.
     */
    void Clear();

    /**
     * @brief Inverts the display colors.
     * 
     * @param invert True to invert the colors (black becomes white, white becomes black), false for normal.
     */
    void Invert(bool invert);

    /**
     * @brief Clears the display to black.
     */
    void ClearBlack();

    /**
     * @brief Displays an image from a boolean array.
     * 
     * @param image A flat array of booleans of size WIDTH * HEIGHT (30,500 elements).
     *              True represents black, False represents white.
     */
    void Display(const bool* image);
    
    /**
     * @brief Displays an image string vector. Useful for easy testing.
     *
     * @param image A flat std::vector<bool> of size WIDTH * HEIGHT.
     */
    void Display(const std::vector<bool>& image);

    /**
     * @brief Puts the e-Paper display into deep sleep mode to save power.
     */
    void Sleep();

    /**
     * @brief Wakes the display from deep sleep and reinitializes it.
     */
    void Wake();

private:
    int rotation_;
    int logicalWidth_;
    int logicalHeight_;
    bool inverted_;

    // BCM GPIO Pins
    static const int RST_PIN = 17;
    static const int DC_PIN = 25;
    static const int CS_PIN = 8;
    static const int BUSY_PIN = 24;
    static const int SPI_CHANNEL = 0;
    static const int SPI_SPEED = 10000000; // 10MHz

    void Reset();
    void SendCommand(uint8_t command);
    void SendData(uint8_t data);
    void ReadBusy();
    void SetWindows(uint16_t xStart, uint16_t yStart, uint16_t xEnd, uint16_t yEnd);
    void SetCursor(uint16_t xStart, uint16_t yStart);
    void TurnOnDisplay();
    void InitHardware();
    void InitDisplay();
};

#endif // EPD2IN13V4_HPP
