(function () {
  const logger = globalThis.sLogger || console;

  const state = {
    assets: {
      page: { url: "", title: "" },
      counts: { videos: 0, images: 0, texts: 0, assets: 0 },
      videos: [],
      images: [],
      texts: [],
      assets: [],
    },
    activeTab: "videos",
    renderSignatureByTab: {
      videos: "",
      images: "",
      texts: "",
      assets: "",
    },
    expandedTextKeys: {},
    loading: false,
    downloading: false,
  };

  const els = {
    bootSplash: document.getElementById("bootSplash"),
    mainContent: document.getElementById("mainContent"),
    status: document.getElementById("status"),
    refreshBtn: document.getElementById("refreshBtn"),
    downloadAllBtn: document.getElementById("downloadAllBtn"),
    assetList: document.getElementById("assetList"),
    videoCount: document.getElementById("videoCount"),
    imageCount: document.getElementById("imageCount"),
    textCount: document.getElementById("textCount"),
    assetCount: document.getElementById("assetCount"),
    tabButtons: Array.from(document.querySelectorAll(".tab-btn")),
  };

  function setPopupState(mode) {
    try {
      if (!document.body) return;
      if (mode) document.body.setAttribute("data-popup-state", mode);
      else document.body.removeAttribute("data-popup-state");
    } catch (_) {}
  }

  function emptyAssets() {
    return {
      page: { url: "", title: "" },
      counts: { videos: 0, images: 0, texts: 0, assets: 0 },
      videos: [],
      images: [],
      texts: [],
      assets: [],
    };
  }

  function escapeHtml(value) {
    return String(value || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clampText(value, max = 180) {
    const text = String(value || "").trim();
    if (text.length <= max) return text;
    return `${text.slice(0, max - 1)}...`;
  }

  function sanitizeFilenamePart(value, fallback = "circle") {
    const text = String(value || fallback)
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return (text || fallback).slice(0, 120);
  }

  function formatDuration(totalSeconds) {
    const value = Number(totalSeconds || 0);
    if (!Number.isFinite(value) || value <= 0) return "";
    const hours = Math.floor(value / 3600);
    const minutes = Math.floor((value % 3600) / 60);
    const seconds = Math.floor(value % 60);
    if (hours > 0) {
      return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
    }
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }

  function keyForAsset(asset, typeHint) {
    const type = String(typeHint || asset?.type || "").toLowerCase();
    const permalink = String(asset?.permalink || "").trim();
    const id = String(asset?.id || "").trim();

    if (type === "text") {
      const text = String(asset?.text || "").trim();
      if (permalink && text) return `text:${permalink}:${text}`;
      if (text) return `text:${text}`;
      return "";
    }

    const url = String(asset?.url || asset?.downloadUrl || asset?.src || "").trim();
    if (id && permalink) return `${type}:${id}:${permalink}`;
    if (id) return `${type}:${id}`;
    if (url) return `${type}:${url}`;
    if (permalink) return `${type}:${permalink}`;
    return "";
  }

  function mergeUniqueAssets(existing, incoming, type) {
    const merged = [];
    const seen = new Set();

    const addItem = (item) => {
      if (!item || typeof item !== "object") return;
      const key = keyForAsset(item, type);
      if (!key || seen.has(key)) return;
      seen.add(key);
      merged.push({ ...item });
    };

    (existing || []).forEach(addItem);
    (incoming || []).forEach(addItem);

    return merged;
  }

  function mergeAssets(current, incoming) {
    const next = {
      page: incoming?.page || current?.page || { url: "", title: "" },
      videos: mergeUniqueAssets(current?.videos, incoming?.videos, "video"),
      images: mergeUniqueAssets(current?.images, incoming?.images, "image"),
      texts: mergeUniqueAssets(current?.texts, incoming?.texts, "text"),
      assets: mergeUniqueAssets(current?.assets, incoming?.assets, "asset"),
    };

    next.counts = {
      videos: next.videos.length,
      images: next.images.length,
      texts: next.texts.length,
      assets: next.assets.length,
    };

    return next;
  }

  function normalizeVideoAsset(video, fallbackPage = {}) {
    if (!video || typeof video !== "object") return null;

    const url =
      String(video.downloadUrl || video.src || video.url || "").trim();
    if (!url) return null;

    return {
      type: "video",
      title: video.postTitle || video.title || fallbackPage.title || "Circle video",
      url,
      downloadUrl: String(video.downloadUrl || "").trim(),
      src: String(video.src || "").trim(),
      poster: String(video.thumbnail || video.poster || "").trim(),
      permalink: String(video.postUrl || video.url || fallbackPage.url || "").trim(),
      source: video.source || "Circle video",
      owner: video.owner || "",
      width: Number(video.width || 0),
      height: Number(video.height || 0),
      duration: Number(video.duration || 0),
      id: String(video.id || "").trim(),
      platform: "Circle",
    };
  }

  function withCounts(assets) {
    const next = assets || emptyAssets();
    next.counts = {
      videos: Array.isArray(next.videos) ? next.videos.length : 0,
      images: Array.isArray(next.images) ? next.images.length : 0,
      texts: Array.isArray(next.texts) ? next.texts.length : 0,
      assets: Array.isArray(next.assets) ? next.assets.length : 0,
    };
    return next;
  }

  async function fallbackToDetectedVideo(tab) {
    if (!tab?.id) return null;

    try {
      const response = await chrome.tabs.sendMessage(
        tab.id,
        { action: "getVideoInfo" },
        { frameId: 0 },
      );
      const video = response?.videoInfo || response?.data || null;
      const asset = normalizeVideoAsset(video, {
        url: tab.url || "",
        title: tab.title || "",
      });
      if (!asset) return null;

      return withCounts({
        page: { url: tab.url || "", title: tab.title || "" },
        videos: [asset],
        images: [],
        texts: [],
        assets: [],
      });
    } catch (_) {
      return null;
    }
  }

  function totalCount(assets) {
    return (
      (assets?.counts?.videos || 0) +
      (assets?.counts?.images || 0) +
      (assets?.counts?.texts || 0) +
      (assets?.counts?.assets || 0)
    );
  }

  function textAssetKey(asset, index) {
    const key = keyForAsset(asset, "text");
    if (key) return key;
    return `text-index-${index}`;
  }

  function setStatus(message, type = "info") {
    if (!els.status) return;
    els.status.textContent = message;
    els.status.className = `status ${type}`;
  }

  function setLoading(isLoading) {
    state.loading = isLoading;
    if (els.refreshBtn) {
      els.refreshBtn.disabled = isLoading || state.downloading;
      els.refreshBtn.textContent = isLoading ? "Scanning..." : "Rescan";
    }
    if (els.downloadAllBtn) {
      els.downloadAllBtn.disabled = isLoading || state.downloading;
    }
  }

  function setMainVisible(visible) {
    if (!els.mainContent) return;
    if (visible) {
      setPopupState("ready");
      els.mainContent.classList.remove("hidden");
      els.mainContent.style.removeProperty("display");
    } else {
      els.mainContent.classList.add("hidden");
      els.mainContent.style.display = "none";
    }
  }

  function updateCounts() {
    if (els.videoCount) els.videoCount.textContent = String(state.assets?.counts?.videos || 0);
    if (els.imageCount) els.imageCount.textContent = String(state.assets?.counts?.images || 0);
    if (els.textCount) els.textCount.textContent = String(state.assets?.counts?.texts || 0);
    if (els.assetCount) els.assetCount.textContent = String(state.assets?.counts?.assets || 0);
  }

  function activeAssets() {
    if (state.activeTab === "videos") return state.assets.videos || [];
    if (state.activeTab === "images") return state.assets.images || [];
    if (state.activeTab === "assets") return state.assets.assets || [];
    return state.assets.texts || [];
  }

  function tabLabel(tab) {
    if (tab === "videos") return "Videos";
    if (tab === "images") return "Images";
    if (tab === "assets") return "Assets";
    return "Text posts";
  }

  function renderAssetList(force = false) {
    if (!els.assetList) return;

    const assets = activeAssets();
    const signature = assets.map((asset) => keyForAsset(asset, state.activeTab)).join("|");
    if (!force && state.renderSignatureByTab[state.activeTab] === signature) {
      return;
    }
    state.renderSignatureByTab[state.activeTab] = signature;
    els.assetList.innerHTML = "";

    if (!assets.length) {
      const empty = document.createElement("div");
      empty.className = "empty-state";
      empty.innerHTML = `
        <h3>No ${escapeHtml(tabLabel(state.activeTab).toLowerCase())} found</h3>
        <p>Scroll the Circle feed, then click <strong>Rescan</strong>.</p>
      `;
      els.assetList.appendChild(empty);
      return;
    }

    assets.forEach((asset, index) => {
      const card = document.createElement("article");
      card.className = "asset-card";
      if (state.activeTab === "texts") {
        card.classList.add("text-card");
      }

      let mediaHtml = "";
      if (state.activeTab === "videos") {
        const thumb = escapeHtml(asset.poster || "");
        mediaHtml = thumb
          ? `<img class="asset-thumb" src="${thumb}" alt="Video preview" />`
          : `<div class="asset-thumb placeholder">VIDEO</div>`;
      } else if (state.activeTab === "images") {
        const src = escapeHtml(asset.url || "");
        mediaHtml = `<img class="asset-thumb" src="${src}" alt="Image preview" />`;
      } else if (state.activeTab === "assets") {
        const preview = escapeHtml(asset.preview || asset.poster || "");
        mediaHtml = preview
          ? `<img class="asset-thumb" src="${preview}" alt="Asset preview" />`
          : `<div class="asset-thumb placeholder">FILE</div>`;
      }

      const title =
        state.activeTab === "texts"
          ? asset.title || `Post ${index + 1}`
          : asset.title || `${tabLabel(state.activeTab).slice(0, -1)} ${index + 1}`;

      const subline =
        state.activeTab === "videos"
          ? [
              asset.owner || null,
              asset.width && asset.height ? `${asset.width}x${asset.height}` : null,
              formatDuration(asset.duration),
            ]
              .filter(Boolean)
              .join(" - ") || "Circle video"
          : state.activeTab === "images"
            ? [
                asset.owner || null,
                asset.width && asset.height ? `${asset.width}x${asset.height}` : null,
              ]
                .filter(Boolean)
                .join(" - ") || "Circle image"
            : state.activeTab === "assets"
              ? [
                  asset.owner || null,
                  asset.fileType || null,
                  asset.fileSize || null,
                ]
                  .filter(Boolean)
                  .join(" - ") || "Circle asset"
            : asset.owner || "Circle post";

      const rawText =
        state.activeTab === "texts"
          ? String(asset.text || "").trim()
          : state.activeTab === "assets"
            ? asset.url || asset.permalink || state.assets?.page?.url || ""
            : asset.permalink || state.assets?.page?.url || "";
      const textKey = textAssetKey(asset, index);
      const isExpandable = state.activeTab === "texts" && rawText.length > 220;
      const isExpanded = !!state.expandedTextKeys[textKey];
      const displayText =
        isExpandable && !isExpanded ? clampText(rawText, 220) : clampText(rawText, 320);

      card.innerHTML = `
        ${mediaHtml}
        <div class="asset-meta">
          <h3>${escapeHtml(title)}</h3>
          <p class="subline">${escapeHtml(subline)}</p>
          <p class="body">${escapeHtml(displayText)}</p>
          ${isExpandable ? `<button class="expand-btn" type="button" data-text-key="${encodeURIComponent(textKey)}">${isExpanded ? "See less" : "See more"}</button>` : ""}
          <div class="asset-actions">
            <button class="download-btn" type="button">Download</button>
            ${(() => {
              const openHref =
                state.activeTab === "assets"
                  ? (asset.url || asset.permalink || "")
                  : (asset.permalink || asset.url || "");
              if (!openHref) return "";
              return `<a class="link-btn" href="${escapeHtml(openHref)}" target="_blank" rel="noreferrer">${state.activeTab === "assets" ? "Open asset" : "Open post"}</a>`;
            })()}
          </div>
        </div>
      `;

      const btn = card.querySelector(".download-btn");
      if (btn) {
        btn.disabled = state.downloading;
        btn.addEventListener("click", async () => {
          await downloadAsset(asset, btn, state.activeTab);
        });
      }

      const expandBtn = card.querySelector(".expand-btn");
      if (expandBtn) {
        expandBtn.addEventListener("click", () => {
          const encodedKey = String(expandBtn.getAttribute("data-text-key") || "");
          const decodedKey = decodeURIComponent(encodedKey);
          state.expandedTextKeys[decodedKey] = !state.expandedTextKeys[decodedKey];
          renderAssetList(true);
        });
      }

      els.assetList.appendChild(card);
    });
  }

  function renderTabs(forceListRender = false) {
    els.tabButtons.forEach((button) => {
      const tab = button.dataset.tab;
      const isActive = tab === state.activeTab;
      button.classList.toggle("active", isActive);
      button.setAttribute("aria-selected", isActive ? "true" : "false");
    });

    if (els.downloadAllBtn) {
      els.downloadAllBtn.textContent = `Download ${tabLabel(state.activeTab)}`;
    }

    renderAssetList(forceListRender);
  }

  async function getActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs?.[0] || null;
  }

  function isCirclePage(url) {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      if (!/^https?:$/.test(parsed.protocol)) return false;
      if (/(^|\.)circle\.(so|com)$/i.test(parsed.hostname)) return true;
      return /^\/c\/[^/]+\/sections\/[^/]+\/lessons\/[^/?#]+/i.test(parsed.pathname);
    } catch (_) {
      return false;
    }
  }

  // White-label communities run on their own domain (e.g. community.example.com), so the URL check
  // above misses them. Ask the page's content script whether it carries Circle markers.
  async function isCircleTab(tab) {
    if (!tab?.id) return false;
    if (isCirclePage(tab.url)) return true;
    try {
      if (!/^https?:$/.test(new URL(tab.url || "").protocol)) return false;
      const response = await chrome.tabs.sendMessage(tab.id, { action: "detectCirclePage" }, { frameId: 0 });
      return !!(response?.success && response.isCircle);
    } catch (_) {
      return false;
    }
  }

  async function extractAssets(options = {}) {
    const reset = !!options.reset;
    const tab = await getActiveTab();
    if (!tab?.id || !(await isCircleTab(tab))) {
      setStatus("Open a Circle page first, then rescan.", "warning");
      state.assets = emptyAssets();
      state.assets.page = { url: tab?.url || "", title: tab?.title || "" };
      updateCounts();
      renderAssetList(true);
      return;
    }

    setLoading(true);
    setStatus(reset ? "Refreshing from current page..." : "Scanning this Circle page...", "info");

    try {
      const response = await chrome.tabs.sendMessage(
        tab.id,
        { action: "extractCircleAssets" },
        { frameId: 0 },
      );

      if (!response?.success || !response.assets) {
        throw new Error(response?.error || "Could not read Circle assets from this page.");
      }

      let incomingAssets = withCounts(response.assets);
      if ((incomingAssets.counts?.videos || 0) === 0) {
        const fallbackAssets = await fallbackToDetectedVideo(tab);
        if (fallbackAssets) {
          incomingAssets = mergeAssets(incomingAssets, fallbackAssets);
        }
      }

      const before = totalCount(state.assets);
      state.assets = reset ? incomingAssets : mergeAssets(state.assets, incomingAssets);
      const after = totalCount(state.assets);
      const added = Math.max(0, after - before);

      updateCounts();
      renderTabs(added > 0 || reset);

      if (reset) {
        setStatus(`Refreshed. Found ${after} items.`, "success");
      } else if (added > 0) {
        setStatus(`Added ${added} new items. Total: ${after}.`, "success");
      } else {
        setStatus(`No new items found. Total: ${after}.`, "info");
      }
    } catch (error) {
      logger.error("extractAssets failed", error);
      setStatus(error?.message || String(error), "error");
    } finally {
      setLoading(false);
    }
  }

  function buildFilenameForAsset(asset, typeHint) {
    const title = sanitizeFilenamePart(asset?.title || "circle");
    const type = String(typeHint || asset?.type || "video").toLowerCase();
    if (type === "text") {
      return `${title}.txt`;
    }
    if (type === "image") {
      const url = String(asset?.url || "");
      const extMatch = url.match(/\.(png|jpe?g|webp|gif)(?:$|[?#])/i);
      return `${title}.${(extMatch?.[1] || "jpg").replace("jpeg", "jpg")}`;
    }
    if (type === "asset") {
      const fileName = String(asset?.fileName || "").trim();
      if (fileName) return sanitizeFilenamePart(fileName, title);

      const url = String(asset?.url || "");
      const extMatch = url.match(/\.(pdf|docx?|xlsx?|csv|pptx?|zip|txt|rtf|json)(?:$|[?#])/i);
      return `${title}.${(extMatch?.[1] || "bin").toLowerCase()}`;
    }
    return `${title}.mp4`;
  }

  function buildTextDataUrl(text) {
    return `data:text/plain;charset=utf-8,${encodeURIComponent(String(text || ""))}`;
  }

  function normalizeAssetType(value) {
    const type = String(value || "").trim().toLowerCase();
    if (type === "videos") return "video";
    if (type === "images") return "image";
    if (type === "texts") return "text";
    if (type === "assets") return "asset";
    return type || "video";
  }

  function getVideoDownloadUrl(asset) {
    return String(
      asset?.embedSrc ||
      asset?.downloadUrl ||
      asset?.src ||
      asset?.url ||
      ""
    ).trim();
  }

  async function buildVideoDownloadMessage(asset, tabId) {
    const url = getVideoDownloadUrl(asset);
    const platform = String(asset?.platform || "").trim().toLowerCase();

    if (platform === "vimeo") {
      try {
        const response = await chrome.runtime.sendMessage({ action: "findVimeoEmbed" });
        if (response?.success && (response.videoInfo || response.embedInfo)) {
          return {
            action: "downloadVideo",
            url: response.embedInfo?.iframeSrc || url,
            videoInfo: response.videoInfo || undefined,
            embedInfo: response.embedInfo || undefined,
            asset,
            tabId,
          };
        }
      } catch (_) {}
    }

    return {
      action: "downloadVideo",
      url,
      videoInfo: asset,
      asset,
      tabId,
    };
  }

  async function downloadAsset(asset, buttonRef, tabHint, options = {}) {
    const allowWhileBatch = !!options.allowWhileBatch;
    if (!asset || (state.downloading && !allowWhileBatch)) return;

    const button = buttonRef || null;
    if (button) {
      button.disabled = true;
      button.textContent = "Starting...";
    }

    try {
      const activeTab = await getActiveTab();
      const tabId = activeTab?.id ?? null;
      const type = normalizeAssetType(tabHint || asset.type || "video");

      if (type === "video") {
        const response = await chrome.runtime.sendMessage(
          await buildVideoDownloadMessage(asset, tabId)
        );
        if (!response?.success) {
          throw new Error(response?.error || "Video download failed.");
        }
      } else if (type === "image") {
        if (!asset.url) throw new Error("No image URL found.");
        await chrome.downloads.download({
          url: asset.url,
          filename: buildFilenameForAsset(asset, "image"),
          conflictAction: "uniquify",
          saveAs: false,
        });
      } else if (type === "asset") {
        if (!asset.url) throw new Error("No asset URL found.");
        await chrome.downloads.download({
          url: asset.url,
          filename: buildFilenameForAsset(asset, "asset"),
          conflictAction: "uniquify",
          saveAs: false,
        });
      } else {
        const textPayload = String(asset.text || "").trim();
        if (!textPayload) throw new Error("No post text found.");
        await chrome.downloads.download({
          url: buildTextDataUrl(textPayload),
          filename: buildFilenameForAsset(asset, "text"),
          conflictAction: "uniquify",
          saveAs: false,
        });
      }

      setStatus("Download started.", "success");
    } catch (error) {
      logger.error("downloadAsset failed", error);
      setStatus(error?.message || String(error), "error");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = "Download";
      }
    }
  }

  async function downloadAllVisible() {
    const assets = activeAssets();
    if (!assets.length) {
      setStatus(`No ${tabLabel(state.activeTab).toLowerCase()} to download.`, "warning");
      return;
    }

    state.downloading = true;
    setLoading(true);
    setStatus(`Starting ${assets.length} downloads...`, "info");

    for (let index = 0; index < assets.length; index += 1) {
      const asset = assets[index];
      setStatus(`Downloading ${index + 1}/${assets.length}...`, "info");
      await downloadAsset(asset, null, state.activeTab, { allowWhileBatch: true });
    }

    state.downloading = false;
    setLoading(false);
    setStatus(`Finished starting ${assets.length} downloads.`, "success");
  }

  function bindEvents() {
    if (els.refreshBtn) {
      els.refreshBtn.title = "Rescan and add newly visible items. Shift+Click to refresh from scratch.";
      els.refreshBtn.addEventListener("click", (event) => {
        if (!state.loading && !state.downloading) {
          const hardReset = Boolean(event?.shiftKey);
          if (hardReset) {
            state.renderSignatureByTab.videos = "";
            state.renderSignatureByTab.images = "";
            state.renderSignatureByTab.texts = "";
            state.renderSignatureByTab.assets = "";
            state.expandedTextKeys = {};
            state.assets = emptyAssets();
            updateCounts();
            renderTabs(true);
            void extractAssets({ reset: true });
          } else {
            void extractAssets({ reset: false });
          }
        }
      });
    }

    if (els.downloadAllBtn) {
      els.downloadAllBtn.addEventListener("click", () => {
        if (!state.loading && !state.downloading) {
          void downloadAllVisible();
        }
      });
    }

    els.tabButtons.forEach((button) => {
      button.addEventListener("click", () => {
        const tab = button.dataset.tab;
        if (!tab || tab === state.activeTab) return;
        state.activeTab = tab;
        renderTabs(true);
      });
    });
  }

  async function init() {
    bindEvents();
    renderTabs();
    setMainVisible(true);
    setStatus("Ready. Open a Circle page to scan its content.", "info");
    await extractAssets({ reset: true });

    try {
      els.bootSplash?.classList.add("hidden");
    } catch (_) {}
  }

  void init();
})();
