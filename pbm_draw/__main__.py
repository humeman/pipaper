#!/usr/bin/env python3
import pygame
import sys
import argparse
import os

def load_pbm(filename):
    try:
        with open(filename, 'r') as f:
            content = f.read()
            
        # Remove comments and whitespace
        lines = []
        for line in content.split('\n'):
            if '#' in line:
                line = line[:line.index('#')]
            line = line.strip()
            if line:
                lines.append(line)
                
        if not lines or lines[0] != 'P1':
            return None
            
        # Find dimensions
        tokens = []
        for line in lines[1:]:
            tokens.extend(line.split())
            
        width = int(tokens[0])
        height = int(tokens[1])
        
        # Read pixels
        pixels = []
        current_row = []
        for token in tokens[2:]:
            for char in token:
                if char in '01':
                    current_row.append(int(char))
                    if len(current_row) == width:
                        pixels.append(current_row)
                        current_row = []
        
        print(f"Successfully loaded {filename} ({width}x{height})")
        return width, height, pixels
    except Exception as e:
        print(f"Failed to load {filename}: {e}")
        return None

def save_pbm(filename, width, height, pixels):
    try:
        with open(filename, 'w') as f:
            f.write("P1\n")
            f.write(f"{width} {height}\n")
            for y in range(height):
                for x in range(width):
                    f.write(f"{1 if pixels[y][x] else 0} ")
                f.write("\n")
        print(f"Successfully saved to {filename}")
    except Exception as e:
        print(f"Failed to save to {filename}: {e}")

def main():
    parser = argparse.ArgumentParser(description='Simple PBM editor')
    parser.add_argument('resolution', type=str, help='Resolution in WxH format (e.g., 64x64)')
    parser.add_argument('output', type=str, nargs='?', default='out.pbm', help='Output filename (default: out.pbm)')
    args = parser.parse_args()

    loaded_data = None
    if os.path.exists(args.output):
        print(f"Output file {args.output} already exists. Attempting to load...")
        loaded_data = load_pbm(args.output)

    if loaded_data:
        width, height, pixels = loaded_data
    else:
        try:
            w_str, h_str = args.resolution.split('x')
            width, height = int(w_str), int(h_str)
        except Exception:
            print("Invalid resolution format. Use WxH (e.g., 64x64).")
            sys.exit(1)
        # 0 for white, 1 for black
        pixels = [[0 for _ in range(width)] for _ in range(height)]

    pygame.init()

    # Calculate scale to fit on screen
    max_screen_size = 800
    scale = min(max_screen_size // width, max_screen_size // height)
    if scale < 1:
        scale = 1
    
    # If the image is very small, scale it up to at least be visible
    if scale < 5 and max_screen_size // width >= 1:
        scale = 5

    screen_width = width * scale
    screen_height = height * scale
    screen = pygame.display.set_mode((screen_width, screen_height))
    pygame.display.set_caption(f"PBM Editor ({width}x{height}) - Output: {args.output}")

    show_grid = True

    clock = pygame.time.Clock()
    running = True

    print(f"Started PBM Editor.")
    print(f"Canvas: {width}x{height}")
    print(f"Scale: {scale}x")
    print(f"Controls:")
    print(f"  Left Click/Drag : Draw (Black)")
    print(f"  Right Click/Drag: Erase (White)")
    print(f"  'g'             : Toggle grid lines")
    print(f"  's'             : Save to output file")

    def apply_tool(pos, val):
        mx, my = pos
        px, py = mx // scale, my // scale
        if 0 <= px < width and 0 <= py < height:
            pixels[py][px] = val

    while running:
        for event in pygame.event.get():
            if event.type == pygame.QUIT:
                running = False
            
            elif event.type == pygame.KEYDOWN:
                if event.key == pygame.K_g:
                    show_grid = not show_grid
                elif event.key == pygame.K_s:
                    save_pbm(args.output, width, height, pixels)
                elif event.key == pygame.K_ESCAPE:
                    running = False
            
            elif event.type == pygame.MOUSEBUTTONDOWN:
                if event.button == 1: # Left click
                    apply_tool(event.pos, 1)
                elif event.button == 3: # Right click
                    apply_tool(event.pos, 0)
                    
            elif event.type == pygame.MOUSEMOTION:
                buttons = pygame.mouse.get_pressed()
                if buttons[0]: # Left click
                    apply_tool(event.pos, 1)
                elif buttons[2]: # Right click
                    apply_tool(event.pos, 0)

        screen.fill((255, 255, 255)) # White background
        
        # Draw pixels
        for y in range(height):
            for x in range(width):
                if pixels[y][x]:
                    pygame.draw.rect(screen, (0, 0, 0), (x * scale, y * scale, scale, scale))

        # Draw grid
        if show_grid and scale >= 3:
            for x in range(0, screen_width, scale):
                pygame.draw.line(screen, (200, 200, 200), (x, 0), (x, screen_height))
            for y in range(0, screen_height, scale):
                pygame.draw.line(screen, (200, 200, 200), (0, y), (screen_width, y))

        # Draw highlight for currently active pixel
        mx, my = pygame.mouse.get_pos()
        px, py = mx // scale, my // scale
        if 0 <= px < width and 0 <= py < height:
            highlight_color = (100, 150, 255)
            thickness = 1 if scale < 4 else 2
            pygame.draw.rect(screen, highlight_color, (px * scale, py * scale, scale, scale), thickness)

        pygame.display.flip()
        clock.tick(60)

    pygame.quit()

if __name__ == "__main__":
    main()
