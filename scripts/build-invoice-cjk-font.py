"""Builds cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf.

Usage: uv run --with fonttools==4.60.1 python scripts/build-invoice-cjk-font.py <NotoSansCJKsc-Regular.otf>

The input is the unmodified font of
https://github.com/notofonts/noto-cjk/tree/Sans2.004/Sans/OTF/SimplifiedChinese
"""
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

OUTPUT = 'cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf'
# CJK_TEXT in backend/functions/shared/invoice-pdf.ts must match every character kept here.
# tests/invoice-pdf-cjk.unit.test.ts checks it.
RANGES = [
    (0x1100, 0x11FF),
    (0x2E80, 0x9FFF),
    (0xA960, 0xA97F),
    (0xAC00, 0xD7FF),
    (0xF900, 0xFAFF),
    (0xFE30, 0xFE4F),
    (0xFF00, 0xFFEF),
    (0x20000, 0x3FFFF),
    # Symbols of common CJK character sets.
    (0x2200, 0x22FF),
    (0x2312, 0x2312),
    (0x2460, 0x24FF),
    (0x2500, 0x26FF),
    (0x2776, 0x2793),
    (0xFE10, 0xFE19),
    (0xFE50, 0xFE6F),
]

font = TTFont(sys.argv[1], recalcTimestamp=False)
# Inter keeps every character it draws, so Latin invoices do not change.
inter = TTFont('public/invoice/Inter-Regular.ttf').getBestCmap()
chars = [c for c in font.getBestCmap() if c not in inter and any(start <= c <= end for start, end in RANGES)]
options = subset.Options(hinting=False, layout_features=[], notdef_outline=True)
options.drop_tables += ['BASE', 'DSIG', 'VORG', 'vhea', 'vmtx']
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=chars)
subsetter.subset(font)
font.save(OUTPUT)
print(f'{len(chars)} characters written to {OUTPUT}')
