"use strict";

const $ = (id) => document.getElementById(id);
const queue = [];
const packages = new Map();
const maxFile = 40 * 1024 * 1024;
const maxPixels = 40000000;
const maxBatch = 24;
let busy = false;
let knownWebp;
let zipBusy = false;

function script(name) {
  if (!packages.has(name)) {
    const loading = new Promise((resolve, reject) => {
      const tag = document.createElement("script");
      tag.src = "vendor/" + name;
      tag.onload = resolve;
      tag.onerror = () => { tag.remove(); reject(new Error("The image decoder could not load.")); };
      document.head.append(tag);
    }).catch((error) => { packages.delete(name); throw error; });
    packages.set(name, loading);
  }
  return packages.get(name);
}

function readable(bytes) {
  return (bytes / 1000).toLocaleString(undefined, { maximumFractionDigits: 3 }) + " KB";
}

function validateDimensions(width, height) {
  if (!width || !height || width * height > maxPixels) throw new Error("Use an image under 40 megapixels.");
}

async function nativeImage(blob) {
  const url = URL.createObjectURL(blob);
  const resource = new Image();
  try {
    resource.src = url;
    await resource.decode();
    validateDimensions(resource.naturalWidth, resource.naturalHeight);
    return { source: resource, width: resource.naturalWidth, height: resource.naturalHeight, dispose: () => URL.revokeObjectURL(url), type: blob.type };
  } catch (error) {
    URL.revokeObjectURL(url);
    if (error.message === "Use an image under 40 megapixels.") throw error;
    throw new Error("This browser cannot decode that image.");
  }
}

async function decode(file) {
  const kind = PixelPress.classify(new Uint8Array(await file.slice(0, 40).arrayBuffer()), file.name, file.type);
  if (kind === "heic") {
    try { return await nativeImage(file); }
    catch (error) { if (error.message.includes("megapixels")) throw error; }
    await script("heic2any.min.js");
    try {
      const converted = await globalThis.heic2any({ blob: file, toType: "image/png", multiple: false });
      return await nativeImage(converted);
    } catch (error) {
      if (error.message?.includes("megapixels")) throw error;
      throw new Error("This HEIC variant could not be decoded. Try exporting it from your camera app as JPEG.");
    }
  }
  if (kind === "tiff") {
    await script("pako_inflate.min.js");
    await script("UTIF.js");
    const buffer = await file.arrayBuffer();
    const pages = globalThis.UTIF.decode(buffer);
    const first = pages.find((page) => page.t256?.[0] && page.t257?.[0] && !(page.t254?.[0] & 1));
    if (!first) throw new Error("No supported image page was found in this TIFF.");
    validateDimensions(first.t256[0], first.t257[0]);
    globalThis.UTIF.decodeImage(buffer, first, pages);
    if (!first.data?.length) throw new Error("This TIFF uses unsupported image data.");
    const pixels = globalThis.UTIF.toRGBA8(first);
    const source = document.createElement("canvas");
    source.width = first.width;
    source.height = first.height;
    validateDimensions(source.width, source.height);
    source.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(pixels), source.width, source.height), 0, 0);
    return { source, width: source.width, height: source.height, dispose: () => { source.width = 1; source.height = 1; }, type: "image/tiff" };
  }
  return nativeImage(file);
}

function canvasBlob(canvas, format, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== format) reject(new Error("This browser cannot export the selected format."));
      else resolve(blob);
    }, format, quality);
  });
}

async function makeThumbnail(image) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 420 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * scale));
  canvas.height = Math.max(1, Math.round(image.height * scale));
  canvas.getContext("2d").drawImage(image.source, 0, 0, canvas.width, canvas.height);
  return URL.createObjectURL(await canvasBlob(canvas, PixelPress.PNG));
}

function filenameFor(filename, target, format) {
  const stem = filename.replace(/\.[^.]+$/, "").replace(/[\/\\:*?"<>|\u0000-\u001f]+/g, "-").slice(0, 95).trim();
  return (stem || "image") + "-" + target + "KB" + PixelPress.extensions[format];
}

function node(tag, className, text) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text) el.textContent = text;
  return el;
}

function remove(item) {
  for (const url of [item.previewUrl, item.result?.url]) if (url) URL.revokeObjectURL(url);
  const index = queue.indexOf(item);
  if (index >= 0) queue.splice(index, 1);
}

function render() {
  const list = document.createDocumentFragment();
  for (const item of queue) {
    const row = node("article", "file-row");
    const source = item.result?.url ?? item.previewUrl;
    const preview = source ? node("img", "thumb") : node("div", "thumb");
    if (source) { preview.src = source; preview.alt = ""; }
    const details = node("div");
    const original = readable(item.file.size) + (item.dimensions ? " · " + item.dimensions : "");
    details.append(node("strong", "", item.file.name), node("small", "", "Original " + original));
    if (item.error) details.append(node("small", "failed", item.error));
    else if (item.result) {
      const change = Math.round((1 - item.result.blob.size / Math.max(1, item.file.size)) * 100);
      const reduction = change > 0 ? " · " + change + "% smaller" : change < 0 ? " · " + Math.abs(change) + "% larger" : "";
      details.append(node("small", "", readable(item.result.blob.size) + " · " + item.result.width + "×" + item.result.height + reduction));
    } else details.append(node("small", "", item.progress || "Ready to compress"));
    const actions = node("div", "file-actions");
    if (item.result) {
      const previewButton = node("button", "", "Compare");
      previewButton.type = "button";
      previewButton.onclick = () => compare(item);
      const link = node("a", "download", "Download");
      link.href = item.result.url;
      link.download = item.result.name;
      actions.append(previewButton, link);
    }
    const discard = node("button", "", "Remove");
    discard.type = "button";
    discard.disabled = busy;
    discard.setAttribute("aria-label", "Remove " + item.file.name);
    discard.onclick = () => { remove(item); render(); };
    actions.append(discard);
    row.append(preview, details, actions);
    list.append(row);
  }
  $("queue").replaceChildren(list);
  $("empty").hidden = queue.length > 0;
  $("compress").disabled = !queue.length || busy;
  $("clear").disabled = !queue.length || busy;
  $("zip").disabled = busy || zipBusy || !queue.some((item) => item.result);
  $("drop-zone").setAttribute("aria-disabled", String(busy));
  for (const el of $("settings-form").querySelectorAll("input,select,[data-kb]")) el.disabled = busy;
}

function status(text) {
  $("status").textContent = text;
}

function addFiles(files) {
  if (busy) return;
  let skipped = 0;
  for (const file of files) {
    if (!file.size || file.size > maxFile || queue.length >= maxBatch) { skipped++; continue; }
    if (!queue.some((item) => item.file.name === file.name && item.file.size === file.size && item.file.lastModified === file.lastModified)) {
      queue.push({ file });
    }
  }
  status(skipped ? "Skipped " + skipped + " files. Limits are 40 MB per image and 24 images per batch." : "Choose a size and compress your photos.");
  render();
}

function compare(item) {
  const dialog = $("compare");
  $("before").src = item.previewUrl;
  $("after").src = item.result.url;
  $("before-label").textContent = "Original · " + readable(item.file.size);
  $("after-label").textContent = "Result · " + readable(item.result.blob.size);
  dialog.showModal();
}

function createEncoder(image, format) {
  const canvas = document.createElement("canvas");
  canvas.width = 0;
  const context = canvas.getContext("2d");
  return async (width, height, quality) => {
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      if (format === PixelPress.JPEG) {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
      }
      context.imageSmoothingQuality = "high";
      context.drawImage(image.source, 0, 0, width, height);
    }
    return canvasBlob(canvas, format, quality);
  };
}

async function supportsWebp() {
  if (knownWebp === undefined) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    try { await canvasBlob(canvas, PixelPress.WEBP, .8); knownWebp = true; }
    catch { knownWebp = false; }
  }
  return knownWebp;
}

async function processImage(item, settings, webp) {
  if (item.result) URL.revokeObjectURL(item.result.url);
  item.result = item.error = undefined;
  const image = await decode(item.file);
  try {
    item.dimensions = image.width + "×" + image.height;
    if (!item.previewUrl) item.previewUrl = await makeThumbnail(image);
    const format = PixelPress.formatFor(image.type || item.file.type, settings.format, webp);
    if (format === PixelPress.WEBP && !webp) throw new Error("This browser cannot export WebP. Choose JPEG or PNG.");
    const result = await PixelPress.fit({
      width: image.width, height: image.height, target: settings.target * 1000, format,
      exact: settings.exact, maxEdge: settings.maxEdge, encode: createEncoder(image, format),
      progress: (text) => { item.progress = text; status(item.file.name + " · " + text); }
    });
    let blob = result.blob;
    if (settings.exact && blob.size !== settings.target * 1000) {
      const bytes = PixelPress.exactBytes(new Uint8Array(await blob.arrayBuffer()), settings.target * 1000, format);
      blob = new Blob([bytes], { type: format });
    }
    item.result = { blob, url: URL.createObjectURL(blob), name: filenameFor(item.file.name, settings.target, format), width: result.w, height: result.h };
  } finally {
    image.dispose();
    item.progress = "";
  }
}

$("settings-form").onsubmit = async (event) => {
  event.preventDefault();
  if (busy || !queue.length) return;
  const settings = {
    target: Number($("target").value), format: $("format").value,
    exact: $("size-mode").value === "exact", maxEdge: Number($("edge").value)
  };
  if (!Number.isInteger(settings.target) || settings.target < 1 || settings.target > 25000 ||
      !Number.isInteger(settings.maxEdge) || settings.maxEdge < 64 || settings.maxEdge > 8192) {
    status("Enter a whole size from 1 to 25,000 KB and a valid maximum dimension."); return;
  }
  busy = true;
  render();
  try {
    const webp = await supportsWebp();
    for (let index = 0; index < queue.length; index++) {
      const item = queue[index];
      status("Opening image " + (index + 1) + " of " + queue.length + "…");
      try { await processImage(item, settings, webp); }
      catch (error) { item.error = error.message || "This image could not be processed."; }
      render();
    }
    const ready = queue.filter((item) => item.result).length;
    status(ready + " of " + queue.length + " images ready to download." + (ready < queue.length ? " See the file details for errors." : ""));
  } finally {
    busy = false;
    render();
  }
};

$("files").onchange = (event) => { addFiles(event.target.files); event.target.value = ""; };
const drop = $("drop-zone");
drop.onclick = () => { if (!busy) $("files").click(); };
drop.onkeydown = (event) => {
  if (event.key === "Enter" || event.key === " ") { event.preventDefault(); drop.click(); }
};
drop.ondragover = (event) => { event.preventDefault(); if (!busy) drop.classList.add("dragging"); };
drop.ondragleave = () => drop.classList.remove("dragging");
drop.ondrop = (event) => { event.preventDefault(); drop.classList.remove("dragging"); addFiles(event.dataTransfer.files); };
$("clear").onclick = () => { while (queue.length) remove(queue[0]); status("Photos are processed on your device."); render(); };

function updatePreset() {
  for (const button of document.querySelectorAll("[data-kb]")) {
    const active = Number(button.dataset.kb) === Number($("target").value);
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

for (const button of document.querySelectorAll("[data-kb]")) button.onclick = () => { $("target").value = button.dataset.kb; updatePreset(); };
$("target").oninput = updatePreset;
$("size-mode").onchange = () => {
  $("size-help").textContent = $("size-mode").value === "exact"
    ? "1 KB = 1,000 bytes. Exact size adds filler metadata when the compressed image is smaller."
    : "1 KB = 1,000 bytes. Outputs never exceed the target.";
};

$("zip").onclick = async () => {
  if (busy || zipBusy) return;
  const ready = queue.filter((item) => item.result).map((item) => item.result);
  if (ready.reduce((sum, file) => sum + file.blob.size, 0) > 100 * 1024 * 1024) {
    status("ZIP downloads are limited to 100 MB. Use the individual download buttons."); return;
  }
  zipBusy = true;
  render();
  status("Preparing your ZIP…");
  try {
    await script("fflate.js");
    const files = Object.create(null);
    for (const [index, file] of ready.entries()) files[String(index + 1).padStart(2, "0") + "-" + file.name] = new Uint8Array(await file.blob.arrayBuffer());
    const zipped = await new Promise((resolve, reject) => globalThis.fflate.zip(files, { level: 0 }, (error, data) => error ? reject(error) : resolve(data)));
    const url = URL.createObjectURL(new Blob([zipped], { type: "application/zip" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "pixelpress-images.zip";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    status("ZIP download ready.");
  } catch {
    status("Could not create the ZIP. Download each image separately.");
  } finally {
    zipBusy = false;
    render();
  }
};

updatePreset();
render();