cmake_minimum_required(VERSION 3.16)
project(PiPaperDriver LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

# On the Pi: hardware ON (default), dev tools OFF.
# On a dev machine: -DPIPAPER_HARDWARE=OFF -DPIPAPER_DEV_TOOLS=ON
option(PIPAPER_HARDWARE  "Build the e-paper daemon (needs WiringPi; Raspberry Pi only)" ON)
option(PIPAPER_DEV_TOOLS "Build the preview tool and tests" OFF)

find_package(nlohmann_json REQUIRED)

# Rendering and frontend logic: no hardware dependencies, so it builds anywhere.
# (stb_truetype comes from the system `stb` headers, e.g. libstb-dev.)
add_library(pipaper_render STATIC
	src/font.cpp
	src/image.cpp
	src/renderer.cpp
	src/text_renderer.cpp
	src/layout_renderer.cpp
	src/frontend.cpp
)
target_include_directories(pipaper_render PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
target_link_libraries(pipaper_render PUBLIC nlohmann_json::nlohmann_json)

if(PIPAPER_HARDWARE)
	find_library(WIRINGPI_LIBRARY NAMES wiringPi REQUIRED)

	add_library(pipaper_epd STATIC src/epd2in13v4.cpp)
	target_include_directories(pipaper_epd PUBLIC ${CMAKE_CURRENT_SOURCE_DIR}/src)
	target_link_libraries(pipaper_epd PUBLIC ${WIRINGPI_LIBRARY})

	add_executable(pipaper-driver src/programs/main.cpp)
	target_link_libraries(pipaper-driver PRIVATE pipaper_epd pipaper_render)
endif()

if(PIPAPER_DEV_TOOLS)
	add_executable(preview src/programs/preview.cpp)
	target_link_libraries(preview PRIVATE pipaper_render)

	enable_testing()
	add_executable(frontend_test tests/frontend_test.cpp)
	target_link_libraries(frontend_test PRIVATE pipaper_render)
	target_compile_definitions(frontend_test PRIVATE
		PIPAPER_TEST_ASSETS="${CMAKE_CURRENT_SOURCE_DIR}/assets")
	add_test(NAME frontend_test COMMAND frontend_test)
endif()
