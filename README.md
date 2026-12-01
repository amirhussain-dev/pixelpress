# PixelPress

[Open PixelPress](https://amirhussain-dev.github.io/pixelpress/)

PixelPress turns photos into files sized for forms, listings, and uploads. Drop in one image or a batch, enter the target in KB, compare the result, and download a single image or a ZIP.

- **Exact size** outputs exactly the requested number of bytes using format-compatible filler when necessary. **At or under target** leaves that filler out.
- Targets range from 1 to 25,000 KB, with 1 KB equal to 1,000 bytes. Smaller targets can reduce resolution or quality.
- Accepts JPEG, PNG, WebP, AVIF, GIF, BMP, ICO and SVG when the browser supports them, with additional decoding for common HEIC/HEIF and TIFF files. Animation and multi-page images become a single still. Raw camera formats and proprietary project formats are outside the supported list.
- Exports JPEG, PNG and WebP. JPEG uses white behind transparent pixels. Browser support is checked before attempting WebP export.
- All image processing happens in the browser. The app can be hosted as static files. No accounts or server upload routes are involved.
- Batches accept up to 24 images, 40 MB per input, and 40 megapixels per decoded image. ZIP downloads are limited to 100 MiB.

## Run

Open `index.html` in a modern browser or serve the directory with any static server. We recommend HTTP hosting for consistent support across browsers.

Vendored libraries are loaded on demand. License and source information lives in [vendor/README.md](vendor/README.md).

Built by [Amir Hussain](https://github.com/amirhussain-dev).
