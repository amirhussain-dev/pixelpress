"use strict";

const PixelPress = (() => {
  const JPEG = "image/jpeg";
  const PNG = "image/png";
  const WEBP = "image/webp";
  const extensions = { [JPEG]: ".jpg", [PNG]: ".png", [WEBP]: ".webp" };
  const paddingMin = { [JPEG]: 4, [PNG]: 12, [WEBP]: 8 };
  const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
    return value >>> 0;
  });

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
    return (crc ^ 0xffffffff) >>> 0;
  }

  function padJpeg(bytes, target) {
    if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error("Invalid JPEG output.");
    const result = new Uint8Array(target);
    const view = new DataView(result.buffer);
    result.set(bytes.subarray(0, 2));
    let cursor = 2;
    let remaining = target - bytes.length;
    while (remaining) {
      let segment = Math.min(65537, remaining);
      if (remaining > segment && remaining - segment < 4) segment -= 4 - (remaining - segment);
      result[cursor] = 255;
      result[cursor + 1] = 254;
      view.setUint16(cursor + 2, segment - 2);
      cursor += segment;
      remaining -= segment;
    }
    result.set(bytes.subarray(2), cursor);
    return result;
  }

  function padPng(bytes, target) {
    const end = bytes.length - 12;
    if (end < 8 || bytes[0] !== 137 || String.fromCharCode(...bytes.subarray(end + 4, end + 8)) !== "IEND") {
      throw new Error("Invalid PNG output.");
    }
    const result = new Uint8Array(target);
    const view = new DataView(result.buffer);
    const filler = target - bytes.length - 12;
    result.set(bytes.subarray(0, end));
    view.setUint32(end, filler);
    result.set([110, 112, 65, 68], end + 4);
    view.setUint32(end + 8 + filler, crc32(result.subarray(end + 4, end + 8 + filler)));
    result.set(bytes.subarray(end), end + 12 + filler);
    return result;
  }

  function padWebp(bytes, target) {
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" ||
        String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP" || target % 2 || bytes.length % 2) {
      throw new Error("Invalid WebP output.");
    }
    const result = new Uint8Array(target);
    result.set(bytes);
    result.set([74, 85, 78, 75], bytes.length);
    const view = new DataView(result.buffer);
    view.setUint32(4, target - 8, true);
    view.setUint32(bytes.length + 4, target - bytes.length - 8, true);
    return result;
  }

  const pad = { [JPEG]: padJpeg, [PNG]: padPng, [WEBP]: padWebp };

  function exactBytes(bytes, target, mime) {
    if (target === bytes.length) return bytes;
    if (!pad[mime] || target - bytes.length < paddingMin[mime]) throw new Error("Exact size is unavailable for this result.");
    return pad[mime](bytes, target);
  }

  function classify(bytes, filename, mime) {
    const hint = filename.toLowerCase();
    const ascii = (start, end) => String.fromCharCode(...bytes.subarray(start, end));
    if (/^image\/(hei[cf]|hei[cf]-sequence)$/.test(mime) || /\.hei[cf]$/.test(hint) ||
      (ascii(4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(ascii(8, 12)))) return "heic";
    if (/\.(tif|tiff)$/.test(hint) || mime === "image/tiff" || ascii(0, 4) === "II*\0" || ascii(0, 4) === "MM\0*") return "tiff";
    return "native";
  }

  function formatFor(sourceType, requested, webpSupported) {
    if (requested !== "auto") return requested;
    if (sourceType === JPEG) return JPEG;
    return webpSupported ? WEBP : PNG;
  }

  async function fit({ width, height, target, format, exact, maxEdge, encode, progress = () => {} }) {
    const limit = target - (exact ? paddingMin[format] : 0);
    let ratio = Math.min(1, maxEdge / Math.max(width, height));
    let lastDimensions = "";
    for (let step = 0; step < 12; step++) {
      const w = Math.max(1, Math.floor(width * ratio));
      const h = Math.max(1, Math.floor(height * ratio));
      const currentDimensions = w + "×" + h;
      if (currentDimensions === lastDimensions) break;
      lastDimensions = currentDimensions;
      progress("Compressing " + currentDimensions + "…");
      const preferred = await encode(w, h, .95);
      if (preferred.size === target || preferred.size <= limit) return { blob: preferred, w, h };
      let smallest = preferred;
      if (format !== PNG) {
        const lower = await encode(w, h, .28);
        smallest = lower.size < preferred.size ? lower : preferred;
        if (lower.size === target || lower.size <= limit) {
          let low = .28;
          let high = .95;
          let best = lower;
          for (let trial = 0; trial < 6; trial++) {
            const quality = (low + high) / 2;
            const candidate = await encode(w, h, quality);
            if (candidate.size === target) return { blob: candidate, w, h };
            if (candidate.size <= limit) { best = candidate; low = quality; }
            else high = quality;
          }
          return { blob: best, w, h };
        }
      }
      if (w === 1 && h === 1) break;
      ratio *= Math.max(.18, Math.min(.84, Math.sqrt(limit / smallest.size) * .89));
    }
    // Encoder overhead dominates at very low targets. Try a minimal image before failing.
    if (lastDimensions !== "1×1") {
      const tiny = await encode(1, 1, .28);
      if (tiny.size <= limit || tiny.size === target) return { blob: tiny, w: 1, h: 1 };
    }
    throw new Error("This encoder cannot reach the requested size. Try JPEG or a higher KB target.");
  }

  return { JPEG, PNG, WEBP, extensions, exactBytes, crc32, classify, formatFor, fit };
})();

if (typeof module !== "undefined" && module.exports) module.exports = PixelPress;