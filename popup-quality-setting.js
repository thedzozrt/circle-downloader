// Popup control for the Circle video quality setting.
//
// Classic script (the popup does not load modules). The storage key and option
// values must match handlers/circle-handler.js, which the background download path
// reads; ~scripts/qa-tests/circle-quality asserts they match.
(function () {
  const STORAGE_KEY = "circleVideoQuality";
  const DEFAULT_VALUE = "best";
  const OPTIONS = ["best", "1080", "720", "480", "360"];

  function normalize(value) {
    const text = String(value ?? "").trim().toLowerCase().replace(/p$/, "");
    return OPTIONS.includes(text) ? text : DEFAULT_VALUE;
  }

  async function load(storageArea) {
    try {
      const data = await storageArea.get([STORAGE_KEY]);
      return normalize(data?.[STORAGE_KEY]);
    } catch (_) {
      return DEFAULT_VALUE;
    }
  }

  async function save(storageArea, value) {
    const normalized = normalize(value);
    await storageArea.set({ [STORAGE_KEY]: normalized });
    return normalized;
  }

  async function bind(select, storageArea, onSaved) {
    if (!select || !storageArea) return null;
    select.value = await load(storageArea);
    select.addEventListener("change", async () => {
      try {
        const saved = await save(storageArea, select.value);
        select.value = saved;
        if (typeof onSaved === "function") onSaved(saved);
      } catch (_) {}
    });
    return select.value;
  }

  const api = { STORAGE_KEY, DEFAULT_VALUE, OPTIONS, normalize, load, save, bind };
  globalThis.CircleQualitySetting = api;

  try {
    const select = globalThis.document?.getElementById?.("videoQualitySelect");
    const storageArea = globalThis.chrome?.storage?.local;
    if (select && storageArea) {
      void bind(select, storageArea, (saved) => {
        const status = globalThis.document.getElementById("status");
        if (!status) return;
        status.textContent =
          saved === DEFAULT_VALUE
            ? "Video quality: best available."
            : `Video quality: up to ${saved}p (or the lowest available).`;
        status.className = "status success";
      });
    }
  } catch (_) {}
})();
