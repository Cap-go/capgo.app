# Invoice assets

Inter 4.1 Regular, Medium and SemiBold are unmodified static TTF files from
https://github.com/rsms/inter/releases/tag/v4.1 (`extras/ttf/`).
Their SIL Open Font License is included in `INTER-LICENSE.txt`.

Chinese, Japanese and Korean text uses
`cloudflare_workers/api/assets/invoice/NotoSansCJKsc-Regular-subset.otf`, which the API
Worker serves. Do not add it to this folder: it is part of the console build, which is
also the mobile app and its live update bundle. The font is a subset of Noto Sans CJK SC
Regular 2.004 from
https://github.com/notofonts/noto-cjk/tree/Sans2.004/Sans/OTF/SimplifiedChinese.
It keeps the Chinese (Simplified and Traditional), Japanese and Korean characters
of that font and common CJK symbols that Inter does not draw. It drops Latin, hinting
and layout features. Its SIL Open Font License is in `NOTO-SANS-CJK-LICENSE.txt` next to
it. Rebuild it with `scripts/build-invoice-cjk-font.py`. It is fetched only for an
invoice that contains CJK text.

`capgo.png` is Capgo's existing invoice logo. These local assets are fetched only
when a PDF is downloaded and embedded into the PDF; no third-party font request
or customer data transfer is required.
