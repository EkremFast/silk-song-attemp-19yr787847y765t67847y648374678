SILKSONG LAZY LOADER — GITHUB PAGES PACKAGE
============================================

Files
-----
index.html
loader.js
sw.js

WHAT IT DOES
------------
- Keeps the supplied clock loading screen.
- Loads the Unity WebGL engine from the existing web-port repository.
- Registers a service worker on your GitHub Pages site.
- Waits until Unity requests a file under StreamingAssets/aa/WebGL/.
- Reads the ZIP directory from the 100 original .part files using byte-range requests.
- Extracts only the requested ZIP entry and streams it to Unity.
- Does not join the 100 archive parts into one 2 GB Blob.
- Does not pre-extract every asset into Cache Storage.
- Retries network reads up to 3 times.
- Uses a lower Unity render pixel ratio on devices reporting 4 GB RAM or less.

HOW TO PUT IT ON GITHUB PAGES
-----------------------------
1. Make a new public GitHub repository for the loader page.
2. Upload index.html, loader.js and sw.js into the repository root.
3. In the repository, open Settings -> Pages.
4. Publish from the main branch and the root folder.
5. Open the HTTPS GitHub Pages URL. Do not open index.html as a local file.
6. The first visit installs the service worker and may reload once. After that, the loader should take control.

IMPORTANT TECHNICAL LIMITATIONS
-------------------------------
1. This is a browser-side lazy ZIP reader. It depends on the source host allowing CORS and HTTP Range requests. If the source ignores Range, the service worker may need to download one whole ~20 MB part at a time; it still never assembles the complete 2 GB archive.
2. This has not been tested against a live Chromebook or the current source repository in a real browser. The archive may use a layout, compression option, or asset path that needs adjustment.
3. The game must request bundle paths matching /StreamingAssets/aa/WebGL/<filename>. If the Unity build requests a different path, the service worker route needs to be adjusted.
4. The ZIP directory is indexed when the first bundle is requested. This reads metadata, not the full asset contents.
5. A single requested asset bundle may itself be large. It is streamed to Unity, but Unity may still allocate substantial memory for it.
6. The Unity .data file, framework and WASM are still loaded by Unity as required by this particular build. This loader does not split or shrink those files.
7. GitHub Pages hosts only the small loader files. The large game files remain on the original source repository. GitHub Pages has a published-site size limit, and Git LFS is not served by GitHub Pages.
8. This package does not contain the game or its assets.

DEBUGGING
---------
If the page stays on "Installing lazy asset loader", refresh once.
If it says "Could not determine the size of archive part", the source host is not exposing the required file-size headers.
If it says "Asset not found in split archive", the ZIP entry naming differs from the requested Unity bundle URL.
If the browser shows a Unity memory error or white screen after the game begins, that may be the game runtime or an individual bundle exceeding the Chromebook's available memory; lazy loading cannot eliminate that limit.

CREDITS / RIGHTS
----------------
This is a third-party loading wrapper. Hollow Knight: Silksong and its game assets belong to their respective rights holders. The wrapper does not include game files.
