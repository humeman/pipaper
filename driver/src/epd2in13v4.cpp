#include "epd2in13v4.hpp"
#include <wiringPi.h>
#include <wiringPiSPI.h>
#include <stdexcept>
#include <iostream>

EPD2In13V4::EPD2In13V4(int rotation) : rotation_(rotation), inverted_(false) {
    if (rotation_ != 0 && rotation_ != 90 && rotation_ != 180 && rotation_ != 270) {
        throw std::invalid_argument("Rotation must be 0, 90, 180, or 270.");
    }

    if (rotation_ == 90 || rotation_ == 270) {
        logicalWidth_ = HEIGHT;
        logicalHeight_ = WIDTH;
    } else {
        logicalWidth_ = WIDTH;
        logicalHeight_ = HEIGHT;
    }

    InitHardware();
    InitDisplay();
}

EPD2In13V4::~EPD2In13V4() {
    Sleep();
}

int EPD2In13V4::GetWidth() const {
    return logicalWidth_;
}

int EPD2In13V4::GetHeight() const {
    return logicalHeight_;
}

void EPD2In13V4::Invert(bool invert) {
    inverted_ = invert;
}

void EPD2In13V4::InitHardware() {
    if (wiringPiSetupGpio() < 0) {
        throw std::runtime_error("Failed to initialize WiringPi using BCM GPIO pins.");
    }

    pinMode(BUSY_PIN, INPUT);
    pullUpDnControl(BUSY_PIN, PUD_UP);
    
    pinMode(RST_PIN, OUTPUT);
    pinMode(DC_PIN, OUTPUT);
    pinMode(CS_PIN, OUTPUT);

    digitalWrite(CS_PIN, HIGH);

    if (wiringPiSPISetup(SPI_CHANNEL, SPI_SPEED) < 0) {
        throw std::runtime_error("Failed to initialize SPI interface.");
    }
}

void EPD2In13V4::Reset() {
    digitalWrite(RST_PIN, HIGH);
    delay(20);
    digitalWrite(RST_PIN, LOW);
    delay(2);
    digitalWrite(RST_PIN, HIGH);
    delay(20);
}

void EPD2In13V4::SendCommand(uint8_t command) {
    digitalWrite(DC_PIN, LOW);
    digitalWrite(CS_PIN, LOW);
    wiringPiSPIDataRW(SPI_CHANNEL, &command, 1);
    digitalWrite(CS_PIN, HIGH);
}

void EPD2In13V4::SendData(uint8_t data) {
    digitalWrite(DC_PIN, HIGH);
    digitalWrite(CS_PIN, LOW);
    wiringPiSPIDataRW(SPI_CHANNEL, &data, 1);
    digitalWrite(CS_PIN, HIGH);
}

void EPD2In13V4::ReadBusy() {
    while (digitalRead(BUSY_PIN) == HIGH) {
        delay(10);
    }
    delay(10);
}

void EPD2In13V4::SetWindows(uint16_t xStart, uint16_t yStart, uint16_t xEnd, uint16_t yEnd) {
    SendCommand(0x44); // SET_RAM_X_ADDRESS_START_END_POSITION
    SendData((xStart >> 3) & 0xFF);
    SendData((xEnd >> 3) & 0xFF);

    SendCommand(0x45); // SET_RAM_Y_ADDRESS_START_END_POSITION
    SendData(yStart & 0xFF);
    SendData((yStart >> 8) & 0xFF);
    SendData(yEnd & 0xFF);
    SendData((yEnd >> 8) & 0xFF);
}

void EPD2In13V4::SetCursor(uint16_t xStart, uint16_t yStart) {
    SendCommand(0x4E); // SET_RAM_X_ADDRESS_COUNTER
    SendData(xStart & 0xFF);

    SendCommand(0x4F); // SET_RAM_Y_ADDRESS_COUNTER
    SendData(yStart & 0xFF);
    SendData((yStart >> 8) & 0xFF);
}

void EPD2In13V4::TurnOnDisplay() {
    SendCommand(0x22); // Display Update Control
    SendData(0xf7);
    SendCommand(0x20); // Activate Display Update Sequence
    ReadBusy();
}

void EPD2In13V4::InitDisplay() {
    Reset();
    ReadBusy();
    SendCommand(0x12);  // SWRESET
    ReadBusy();

    SendCommand(0x01); // Driver output control
    SendData(0xF9);
    SendData(0x00);
    SendData(0x00);

    SendCommand(0x11); // data entry mode
    SendData(0x03);

    SetWindows(0, 0, WIDTH - 1, HEIGHT - 1);
    SetCursor(0, 0);

    SendCommand(0x3C); // BorderWavefrom
    SendData(0x05);

    SendCommand(0x21); // Display update control
    SendData(0x00);
    SendData(0x80);

    SendCommand(0x18); // Read built-in temperature sensor
    SendData(0x80);
    ReadBusy();
}

void EPD2In13V4::Clear() {
    uint16_t widthBytes = (WIDTH % 8 == 0) ? (WIDTH / 8) : (WIDTH / 8 + 1);
    
    SendCommand(0x24);
    for (uint16_t j = 0; j < HEIGHT; j++) {
        for (uint16_t i = 0; i < widthBytes; i++) {
            SendData(0xFF); // White
        }
    }
    TurnOnDisplay();
}

void EPD2In13V4::ClearBlack() {
    uint16_t widthBytes = (WIDTH % 8 == 0) ? (WIDTH / 8) : (WIDTH / 8 + 1);
    
    SendCommand(0x24);
    for (uint16_t j = 0; j < HEIGHT; j++) {
        for (uint16_t i = 0; i < widthBytes; i++) {
            SendData(0x00); // Black
        }
    }
    TurnOnDisplay();
}

void EPD2In13V4::Display(const bool* image) {
    uint16_t widthBytes = (WIDTH % 8 == 0) ? (WIDTH / 8) : (WIDTH / 8 + 1);
    
    SendCommand(0x24);
    for (uint16_t j = 0; j < HEIGHT; j++) {
        for (uint16_t i = 0; i < widthBytes; i++) {
            uint8_t byteData = 0x00;
            for (uint8_t bit = 0; bit < 8; bit++) {
                uint16_t x = i * 8 + bit;
                // Since 0xFF is white and 0x00 is black on the EPD, 
                // we set the bit to 1 (white) if the boolean image is false (white),
                // and 0 (black) if the boolean image is true (black).
                if (x < WIDTH) {
                    uint16_t lx = 0, ly = 0;
                    switch (rotation_) {
                        case 0:
                            lx = x;
                            ly = j;
                            break;
                        case 90:
                            lx = HEIGHT - 1 - j;
                            ly = x;
                            break;
                        case 180:
                            lx = WIDTH - 1 - x;
                            ly = HEIGHT - 1 - j;
                            break;
                        case 270:
                            lx = j;
                            ly = WIDTH - 1 - x;
                            break;
                    }
                    bool isBlack = image[ly * logicalWidth_ + lx];
                    if (inverted_) {
                        isBlack = !isBlack;
                    }
                    if (!isBlack) {
                        byteData |= (0x80 >> bit);
                    }
                } else {
                    // Out of bounds pixels padded with white (1)
                    byteData |= (0x80 >> bit);
                }
            }
            SendData(byteData);
        }
    }
    TurnOnDisplay();
}

void EPD2In13V4::Display(const std::vector<bool>& image) {
    if (image.size() != static_cast<size_t>(logicalWidth_ * logicalHeight_)) {
        throw std::invalid_argument("Image vector size must be logicalWidth * logicalHeight");
    }
    bool* boolArray = new bool[logicalWidth_ * logicalHeight_];
    for (size_t i = 0; i < logicalWidth_ * logicalHeight_; ++i) {
        boolArray[i] = image[i];
    }
    Display(boolArray);
    delete[] boolArray;
}

void EPD2In13V4::Sleep() {
    SendCommand(0x10); // Deep sleep
    SendData(0x01);
    delay(100);
}

void EPD2In13V4::Wake() {
    InitDisplay();
}
