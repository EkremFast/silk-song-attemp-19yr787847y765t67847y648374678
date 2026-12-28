(() => {
  "use strict";

  const $ = id => document.getElementById(id);
  const loadingText = $("loading-text");
  const detail = $("load-detail");
  const retryButton = $("retry-button");
  const clock = $("clockLoad");
  const loadingBar = $("unity-loading-bar");
  const progress = $("unity-progress-bar-full");
  const warning = $("unity-warning");
  const canvas = $("unity-canvas");

  const GAME_BASE = "https://cdn.jsdelivr.net/gh/web-ports/hollow-knight-silksong@master/";
  const STREAMING_ROOT = new URL("./game-streaming/", location.href).href;
  const SERVICE_WORKER = new URL("./sw.js", location.href);

  let started = false;
  let unityStarted = false;

  function setStatus(main, sub = "") {
    loadingText.childNodes[0].textContent = main;
    detail.textContent = sub;
  }

  function showError(error) {
    console.error(error);
    setStatus("Could not start the lazy loader", error && error.message ? error.message : String(error));
    retryButton.style.display = "inline-block";
  }

  function showBanner(message, type) {
    const item = document.createElement("div");
    item.textContent = message;
    item.style.cssText =
      "padding:9px 12px;margin:5px 0;border-radius:5px;color:#111;background:" +
      (type === "error" ? "#ff7777" : type === "warning" ? "#ffe58a" : "#ddd");
    warning.appendChild(item);
    if (type !== "error") {
      setTimeout(() => {
        item.remove();
        if (!warning.children.length) warning.style.display = "none";
      }, 6500);
    }
    warning.style.display = "block";
  }

  function listenForWorkerMessages() {
    navigator.serviceWorker.addEventListener("message", event => {
      const data = event.data || {};
      if (data.type === "STATUS") setStatus(data.main, data.detail || "");
      if (data.type === "ERROR") setStatus("Asset loading error", data.message || "Unknown service worker error");
    });
  }

  async function installLazyWorker() {
    if (!("serviceWorker" in navigator)) {
      throw new Error("This browser does not support service workers. Open the GitHub Pages HTTPS address in Chrome.");
    }
    if (!window.isSecureContext) {
      throw new Error("The lazy loader needs HTTPS. Use the published GitHub Pages address, not a local file.");
    }

    setStatus("Installing lazy asset loader…", "This only needs to happen the first time");
    const registration = await navigator.serviceWorker.register(SERVICE_WORKER.href, {
      scope: new URL("./", location.href).pathname,
      updateViaCache: "none"
    });
    await navigator.serviceWorker.ready;

    if (!navigator.serviceWorker.controller) {
      // First visit: take control, then reload once so all Unity requests are intercepted.
      setStatus("Finishing setup…", "Reloading once to activate the asset loader");
      await new Promise(resolve => {
        navigator.serviceWorker.addEventListener("controllerchange", resolve, { once: true });
        setTimeout(resolve, 4000);
      });
      if (!navigator.serviceWorker.controller) {
        throw new Error("The service worker did not take control. Refresh the GitHub Pages page and try again.");
      }
    }
    listenForWorkerMessages();
    navigator.serviceWorker.controller?.postMessage({ type: "PING" });
    return registration;
  }

  async function startUnity() {
    if (unityStarted) return;
    unityStarted = true;
    setStatus("Starting Unity…", "The large asset archive will be read only when the game requests a bundle");
    loadingBar.style.display = "block";

    const config = {
      dataUrl: GAME_BASE + "Build/w-pt.data.unityweb",
      frameworkUrl: GAME_BASE + "Build/w-pt.framework.js.unityweb",
      codeUrl: GAME_BASE + "Build/w-pt.wasm.unityweb",
      streamingAssetsUrl: STREAMING_ROOT,
      companyName: "Web Port",
      productName: "Hollow Knight Silksong",
      productVersion: "1.0",
      devicePixelRatio: (navigator.deviceMemory && navigator.deviceMemory <= 4) ? 0.75 : 1,
      showBanner
    };

    const script = document.createElement("script");
    script.src = GAME_BASE + "Build/w-pt.loader.js";
    script.onload = () => {
      try {
        createUnityInstance(canvas, config, value => {
          const percent = Math.round(value * 100);
          progress.style.width = percent + "%";
          setStatus("Loading Unity…", percent + "% · Game bundles are fetched on demand");
        }).then(() => {
          setStatus("Game ready", "");
          clock.classList.add("fade");
          loadingText.style.opacity = "0";
          setTimeout(() => {
            clock.remove();
            loadingText.remove();
          }, 550);
        }).catch(error => {
          unityStarted = false;
          showError(error);
        });
      } catch (error) {
        unityStarted = false;
        showError(error);
      }
    };
    script.onerror = () => {
      unityStarted = false;
      showError(new Error("Unity loader could not be downloaded from the source repository."));
    };
    document.body.appendChild(script);
  }

  async function run() {
    if (started) return;
    started = true;
    retryButton.style.display = "none";
    try {
      await installLazyWorker();
      await startUnity();
    } catch (error) {
      started = false;
      showError(error);
    }
  }

  retryButton.addEventListener("click", () => {
    unityStarted = false;
    started = false;
    run();
  });

  // Subtle hand motion while the clock is visible.
  const hand = clock.querySelectorAll("svg path")[4];
  let angle = 0;
  function animateClock() {
    if (!clock.isConnected || clock.classList.contains("fade")) return;
    angle = (angle + 1.4) % 360;
    hand.setAttribute("transform", `rotate(${angle} 190 206)`);
    requestAnimationFrame(animateClock);
  }
  requestAnimationFrame(animateClock);

  run();
})();