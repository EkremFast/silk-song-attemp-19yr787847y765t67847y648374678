/* Lazy ZIP-to-Addressables bridge.
   This service worker reads the 100 contiguous ZIP chunks by byte range.
   It does not merge the archive and does not extract all entries up front. */
"use strict";

importScripts("https://cdn.jsdelivr.net/npm/@zip.js/zip.js@2.8.35/dist/zip-full.min.js");

const SOURCE_BASE = "https://raw.githubusercontent.com/web-ports/hollow-knight-silksong/master/";
const PART_COUNT = 100;
const PART_PREFIX = "StreamingAssets/aa/WebGL.zip.part";
const RETRIES = 3;
const MAX_PARALLEL_SIZE_CHECKS = 8;

let zipReaderPromise = null;
let entryMap = null;
let archiveReader = null;
let activeClients = new Set();

function sendStatus(main, detail = "") {
  for (const client of activeClients) client.postMessage({ type: "STATUS", main, detail });
}

function sendError(message) {
  for (const client of activeClients) client.postMessage({ type: "ERROR", message });
}

async function fetchRetry(url, options = {}, label = "asset") {
  let lastError;
  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response;
    } catch (error) {
      lastError = error;
      if (attempt < RETRIES) {
        sendStatus("Network hiccup — retrying…", `${label} · try ${attempt + 1} of ${RETRIES}`);
        await new Promise(resolve => setTimeout(resolve, 500 * attempt));
      }
    }
  }
  throw new Error(`${label} failed after ${RETRIES} attempts: ${lastError?.message || "network error"}`);
}

class SplitArchiveReader extends zip.Reader {
  constructor() {
    super();
    this.parts = [];
    this.pendingWholeParts = new Map();
    this.lastWholePart = null;
  }

  async init() {
    await super.init?.();
    sendStatus("Checking archive pieces…", "Reading file sizes only — not downloading the 2 GB archive");
    const sizes = new Array(PART_COUNT);
    let cursor = 0;
    const workers = Array.from({ length: MAX_PARALLEL_SIZE_CHECKS }, async () => {
      while (true) {
        const index = cursor++;
        if (index >= PART_COUNT) return;
        const url = SOURCE_BASE + PART_PREFIX + (index + 1);
        let size = 0;
        try {
          const head = await fetchRetry(url, { method: "HEAD", cache: "no-store" }, `Part ${index + 1} size`);
          size = Number(head.headers.get("Content-Length") || 0);
        } catch (_) {}
        if (!Number.isFinite(size) || size <= 0) {
          const probe = await fetchRetry(url, {
            headers: { Range: "bytes=0-0" },
            cache: "no-store"
          }, `Part ${index + 1} size check`);
          const range = probe.headers.get("Content-Range") || "";
          const match = range.match(/\/(\d+)$/);
          if (match) size = Number(match[1]);
          else size = Number(probe.headers.get("Content-Length") || 0);
          await probe.body?.cancel();
        }
        if (!Number.isFinite(size) || size <= 0) throw new Error(`Could not determine the size of archive part ${index + 1}.`);
        sizes[index] = size;
      }
    });
    await Promise.all(workers);

    let offset = 0;
    this.parts = sizes.map((size, index) => {
      const part = { number: index + 1, size, start: offset, end: offset + size };
      offset += size;
      return part;
    });
    this.size = offset;
  }

  async getPartRange(part, start, length) {
    const end = start + length - 1;
    const url = SOURCE_BASE + PART_PREFIX + part.number;

    // Some raw-file hosts ignore Range. Keep at most one whole ~20 MB part in memory.
    if (this.lastWholePart && this.lastWholePart.number === part.number) {
      return this.lastWholePart.bytes.slice(start, start + length);
    }

    let lastError;
    for (let attempt = 1; attempt <= RETRIES; attempt++) {
      try {
        const response = await fetch(url, {
          headers: { Range: `bytes=${start}-${end}` },
          cache: "no-store"
        });
        if (response.status === 206) {
          const bytes = new Uint8Array(await response.arrayBuffer());
          if (bytes.length !== length) throw new Error(`Short range response (${bytes.length}/${length})`);
          return bytes;
        }
        if (response.status === 200) {
          let pending = this.pendingWholeParts.get(part.number);
          if (!pending) {
            pending = response.arrayBuffer().then(buffer => {
              const bytes = new Uint8Array(buffer);
              this.lastWholePart = { number: part.number, bytes };
              return bytes;
            }).finally(() => this.pendingWholeParts.delete(part.number));
            this.pendingWholeParts.set(part.number, pending);
          } else {
            await response.body?.cancel();
          }
          const whole = await pending;
          if (whole.length < start + length) throw new Error("Server returned a shorter-than-expected archive part.");
          return whole.slice(start, start + length);
        }
        throw new Error(`HTTP ${response.status}`);
      } catch (error) {
        lastError = error;
        if (attempt < RETRIES) await new Promise(resolve => setTimeout(resolve, 500 * attempt));
      }
    }
    throw new Error(`Archive part ${part.number} failed: ${lastError?.message || "network error"}`);
  }

  async readUint8Array(offset, length) {
    const stop = Math.min(offset + length, this.size);
    if (offset >= stop) return new Uint8Array(0);

    const slices = [];
    let position = offset;
    while (position < stop) {
      const part = this.parts.find(item => position >= item.start && position < item.end);
      if (!part) throw new Error(`No archive part contains byte ${position}.`);
      const localOffset = position - part.start;
      const count = Math.min(stop - position, part.size - localOffset);
      slices.push(await this.getPartRange(part, localOffset, count));
      position += count;
    }

    if (slices.length === 1) return slices[0];
    const result = new Uint8Array(stop - offset);
    let written = 0;
    for (const slice of slices) {
      result.set(slice, written);
      written += slice.length;
    }
    return result;
  }
}

async function getArchiveIndex() {
  if (zipReaderPromise) return zipReaderPromise;

  zipReaderPromise = (async () => {
    if (!self.zip || !zip.Reader || !zip.ZipReader) {
      throw new Error("ZIP library did not load inside the service worker.");
    }
    zip.configure({ useWebWorkers: false });
    archiveReader = new SplitArchiveReader();
    const reader = new zip.ZipReader(archiveReader, { useWebWorkers: false });
    sendStatus("Reading ZIP directory…", "Only the archive index is being read");
    const entries = await reader.getEntries();
    const map = new Map();

    for (const entry of entries) {
      if (entry.directory) continue;
      const base = entry.filename.split("/").pop();
      if (!base) continue;
      if (map.has(base)) {
        // Prefer the entry whose path includes the expected WebGL directory.
        const previous = map.get(base);
        const currentScore = /(^|\/)WebGL\//i.test(entry.filename) ? 1 : 0;
        const previousScore = /(^|\/)WebGL\//i.test(previous.filename) ? 1 : 0;
        if (currentScore > previousScore) map.set(base, entry);
        else if (currentScore === previousScore) {
          throw new Error(`Duplicate asset filename in ZIP: ${base}`);
        }
      } else {
        map.set(base, entry);
      }
    }

    if (!map.size) throw new Error("No files were found in the WebGL ZIP archive.");
    entryMap = map;
    sendStatus("Asset index ready", `${map.size.toLocaleString()} files indexed. Game assets will load when requested.`);
    return map;
  })().catch(error => {
    zipReaderPromise = null;
    sendError(error.message || String(error));
    throw error;
  });

  return zipReaderPromise;
}

function isBundleRequest(url) {
  return /\/aa\/WebGL\/[^/]+$/i.test(url.pathname);
}

function getAssetName(url) {
  return decodeURIComponent(url.pathname.split("/").pop());
}

async function serveBundle(request, url) {
  const entries = await getArchiveIndex();
  const name = getAssetName(url);
  const entry = entries.get(name);

  if (!entry) {
    return new Response(`Asset not found in split archive: ${name}`, {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" }
    });
  }

  const headers = new Headers({
    "Content-Type": "application/octet-stream",
    "Cache-Control": "no-store",
    "X-Lazy-Asset": "1"
  });

  if (request.method === "HEAD") {
    headers.set("Content-Length", String(entry.uncompressedSize));
    return new Response(null, { status: 200, headers });
  }

  sendStatus("Loading requested asset…", `${name} · ${(entry.uncompressedSize / 1048576).toFixed(1)} MB`);
  const stream = new TransformStream();
  const extraction = entry.getData(stream.writable, { useWebWorkers: false })
    .catch(error => {
      sendError(`Could not extract ${name}: ${error.message || error}`);
      try { stream.writable.abort(error); } catch (_) {}
    });

  // Keep the extraction promise alive while the browser consumes the response stream.
  extraction.catch(() => {});
  return new Response(stream.readable, { status: 200, headers });
}

async function proxyStreamingAsset(url) {
  const relative = url.pathname.split("/game-streaming/").pop();
  const target = SOURCE_BASE + "StreamingAssets/" + relative;
  return fetch(target, { method: "GET", redirect: "follow", cache: "no-store" });
}

self.addEventListener("install", event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("message", event => {
  if (event.source && event.source.id) activeClients.add(event.source);
  if (event.data && event.data.type === "PING") {
    event.source?.postMessage({ type: "STATUS", main: "Lazy loader active", detail: "Waiting for Unity asset requests" });
  }
});

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET" && request.method !== "HEAD") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (!url.pathname.includes("/game-streaming/")) return;

  event.respondWith((async () => {
    try {
      if (isBundleRequest(url)) return await serveBundle(request, url);
      return await proxyStreamingAsset(url);
    } catch (error) {
      sendError(error.message || String(error));
      return new Response(`Lazy loader error: ${error.message || error}`, {
        status: 502,
        headers: { "Content-Type": "text/plain; charset=utf-8" }
      });
    }
  })());
});
