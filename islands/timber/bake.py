"""Bake the two timber packs: python3 -m islands.timber.bake."""
from pathlib import Path
import math
import random
from PIL import Image, ImageDraw
from islands.vox import Vox

ROOT = Path(__file__).resolve().parents[2]


def swatch(kind, seed, japan):
    rng = random.Random(seed)
    colors = {'soil': (105, 91, 62), 'moss': (87, 98, 66), 'stone': (118, 120, 111),
              'wood': (103, 67, 43), 'dark': (62, 47, 37), 'plaster': (174, 150, 116),
              'paper': (219, 207, 174), 'roof': (66, 75, 77), 'indigo': (49, 65, 85),
              'red': (141, 52, 37), 'waterbed': (80, 91, 83)}
    base = colors[kind]
    im = Image.new('RGB', (64, 64))
    for y in range(64):
        for x in range(64):
            n = rng.randrange(-9, 10)
            if kind in ('wood', 'dark'):
                n += int(7 * math.sin(x * 0.7 + math.sin(y / 17)))
                if x % 16 == 0:
                    n -= 28
            elif kind == 'roof':
                n += 11 if x % 12 < 3 else -5
                if y % 16 == 0:
                    n -= 20
            elif kind == 'stone':
                if y % 16 < 2 or (x + (y // 16 % 2) * 16) % 32 < 2:
                    n -= 26
            elif kind == 'paper':
                n //= 3
                if x % 21 == 0 or y % 32 == 0:
                    n -= 48
            im.putpixel((x, y), tuple(max(0, min(255, c + n)) for c in base))
    return im


def star(draw, x, y, radius, angle=-math.pi / 2):
    points = [(x + math.cos(angle + i * math.pi / 5) * radius * (1 if i % 2 == 0 else 0.382),
               y + math.sin(angle + i * math.pi / 5) * radius * (1 if i % 2 == 0 else 0.382)) for i in range(10)]
    draw.polygon(points, fill='#ffde00')


for pack in ('chongqing', 'osaka'):
    japan = pack == 'osaka'
    out = ROOT / 'dist/artpacks' / pack
    out.mkdir(parents=True, exist_ok=True)
    models = ROOT / 'dist/models/artpacks' / pack
    models.mkdir(parents=True, exist_ok=True)
    ground = Image.new('RGB', (512, 512))
    for tile in range(64):
        kind = ['soil', 'moss', 'stone', 'soil', 'stone', 'waterbed', 'wood', 'moss'][tile % 8]
        cell = swatch(kind, tile, japan)
        if tile >= 16:
            cell = swatch('stone' if tile < 32 or tile >= 48 else 'wood', tile, japan)
            draw = ImageDraw.Draw(cell)
            mask = tile % 16
            # Same north/east/south/west mask as groundMap.
            if tile < 48:
                for bit, rect in [(1, (0, 0, 63, 3)), (2, (60, 0, 63, 63)), (4, (0, 60, 63, 63)), (8, (0, 0, 3, 63))]:
                    if not mask & bit:
                        draw.rectangle(rect, fill=(77, 83, 65))
        ground.paste(cell, ((tile % 8) * 64, (tile // 8) * 64))
    ground.save(out / (pack + '-ground.png'))
    atlas = Image.new('RGB', (256, 256))
    kinds = ['stone', 'wood', 'paper', 'stone', 'dark', 'plaster', 'wood', 'moss',
             'red', 'indigo', 'wood', 'dark', 'stone', 'paper', 'wood', 'roof']
    for tile, kind in enumerate(kinds):
        atlas.paste(swatch(kind, 100 + tile, japan), ((tile % 4) * 64, (tile // 4) * 64))
    atlas.save(ROOT / 'dist/textures' / (pack + '-timber.png'))
    flag = Image.new('RGB', (45, 30), '#ffffff' if japan else '#ee1c25')
    draw = ImageDraw.Draw(flag)
    if japan:
        draw.ellipse((13, 6, 31, 24), fill='#bc002d')
    else:
        star(draw, 7.5, 7.5, 4.5)
        for x, y in [(15, 3), (18, 6), (18, 10.5), (15, 13.5)]:
            star(draw, x, y, 1.5, math.atan2(7.5 - y, 7.5 - x))
    vox = Vox(48, 3, 38)
    vox.box((0, 0, 0), (2, 2, 38), '66503b')
    for y in range(30):
        for x in range(45):
            color = ''.join(f'{c:02x}' for c in flag.getpixel((x, y)))
            vox.box((x + 2, 1, 36 - y), (x + 3, 2, 37 - y), color)
    vox.save(models / 'flag.vox')
    lantern = Vox(12, 12, 20)
    for z in range(3, 17):
        inset = 2 if z in (3, 16) else 1 if z in (4, 15) else 0
        lantern.box((inset, inset, z), (12 - inset, 12 - inset, z + 1), 'e3cb94' if japan else 'ba422b')
        if z % 3 == 0:
            lantern.box((inset, inset, z), (12 - inset, 12 - inset, z + 1), 'a68e67' if japan else '8f3021')
    lantern.box((4, 4, 0), (8, 8, 3), '66503b')
    lantern.box((4, 4, 17), (8, 8, 20), '66503b')
    lantern.save(models / 'lantern.vox')
    if japan:
        curtain = Vox(32, 2, 16)
        curtain.box((0, 0, 14), (32, 2, 16), '66503b')
        for x in range(4):
            curtain.box((x * 8, 0, 0), (x * 8 + 7, 1, 14), '34475e')
            curtain.box((x * 8 + 3, 0, 7), (x * 8 + 5, 1, 11), 'd5c9a5')
        curtain.save(models / 'noren.vox')
