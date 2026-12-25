if (typeof globalThis !== 'undefined' && globalThis.__CIRCLE_CONTENT_ENHANCED_LOADED__) {
  // Avoid duplicate top-level declarations when the content script is reinjected.
} else {
  try {
    if (typeof globalThis !== 'undefined') {
      globalThis.__CIRCLE_CONTENT_ENHANCED_LOADED__ = true;
    }
  } catch (_) {}

// =================================================================================================
//
//        UNIFIED CONTENT SCRIPT - MULTI-PLATFORM VIDEO DETECTOR (MODULAR)
//
// =================================================================================================

// Hard guard: only run on supported pages (Circle/Tella heuristics)
(() => {
  try {
    const h = (typeof location !== 'undefined' && location.hostname) ? location.hostname : '';
    const path = (typeof location !== 'undefined' && location.pathname) ? location.pathname : '';
    const hostIsCircle = /(^|\.)circle\.so$/i.test(h) || /(^|\.)circle\.com$/i.test(h);
    const hostIsTella = /(^|\.)tella\.tv$/i.test(h);
    const looksLikeCircleLesson = /^\/c\/[^/]+\/sections\/[^/]+\/lessons\/[^/?#]+/i.test(path);
    const assetCheck = document.querySelector('script[src*="circle.so"], link[href*="circle.so"], script[src*="tella.tv"], link[href*="tella.tv"]');

    let windowCheck = false;
    try {
      const w = typeof window !== 'undefined' ? window : {};
      // Circle pages often expose CDN_HOST pointing at assets-v2.circle.so
      windowCheck = !!(w.CDN_HOST && String(w.CDN_HOST).includes('circle.so'))
        || !!(w.ANALYTICS_TRACKER_URL && String(w.ANALYTICS_TRACKER_URL).includes('circle'));
    } catch (_) {}

    const isSupportedPage = hostIsCircle || hostIsTella || looksLikeCircleLesson || !!assetCheck || !!windowCheck;
    if (!isSupportedPage) {
      try { console.log('[Circle Downloader] Supported platform identifiers not found on this page. Exiting content script.'); } catch (_) {}
      try { chrome.runtime.onMessage.addListener(() => {}); } catch (_) {}
      throw new Error('__CIRCLE_EXIT__');
    } else {
      try { console.log('[Circle Downloader] Circle platform detected. Initializing...'); } catch (_) {}
    }
  } catch (_) {}
})();

// Hard guard: if injected accidentally on blocked hosts, no-op immediately
try {
  const h = location.hostname;
  if (/(^|\.)skool\.com$/i.test(h) || /(^|\.)video\.skool\.com$/i.test(h) || /^kajabi\.com$/i.test(h) || /(^|\.)kajabi\.com$/i.test(h)) {
    // Optionally log once to console for debugging
    console.log('[Circle Downloader] Disabled on this site.');
    // Create a benign no-op listener so Chrome considers the content script alive but idle
    try { chrome.runtime.onMessage.addListener(() => {}); } catch (_) {}
    // Prevent rest of the script from executing
    // eslint-disable-next-line no-constant-condition
    if (true) { throw new Error('__EXT_DISABLED_SITE__'); }
  }
} catch (_) {}

const isTopFrame = (() => {
  try {
    return window.top === window.self;
  } catch (_) {
    return true;
  }
})();

const SKOOL_CONTROL_EVENTS = {
  cancel: 'skoolDownloader:cancelDownload',
  clear: 'skoolDownloader:clearCompleted',
  cancelAll: 'skoolDownloader:cancelAll'
};

let controlEventsRegistered = false;

function requestDownloadCancel(downloadId) {
  if (!downloadId) {
    console.warn('⚠️ cancel event received without a downloadId');
    return false;
  }

  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelDownload === 'function') {
    try {
      window.globalDownloadManager.cancelDownload(downloadId);
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancel failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelDownload', downloadId })
        .catch((error) => {
          console.error('❌ Cancel request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}



function requestClearCompletedDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.clearCompletedDownloads === 'function') {
    try {
      window.globalDownloadManager.clearCompletedDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Failed to clear completed downloads via manager:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'clearCompletedDownloads' })
        .catch((error) => {
          console.error('❌ clearCompletedDownloads request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function requestCancelAllDownloads() {
  let handled = false;

  if (window.globalDownloadManager && typeof window.globalDownloadManager.cancelAllDownloads === 'function') {
    try {
      window.globalDownloadManager.cancelAllDownloads();
      handled = true;
    } catch (error) {
      console.error('❌ Download manager cancelAll failed:', error);
    }
  }

  if (typeof chrome !== 'undefined' && chrome.runtime) {
    try {
      chrome.runtime
        .sendMessage({ action: 'cancelAllDownloads' })
        .catch((error) => {
          console.error('❌ Cancel all request failed:', error);
        });
      handled = true;
    } catch (error) {
      console.error('❌ Chrome runtime error:', error);
    }
  }

  return handled;
}

function ensureControlEventsRegistered() {
  if (controlEventsRegistered) {
    return;
  }

  try {
    document.addEventListener(SKOOL_CONTROL_EVENTS.cancel, (event) => {
      try {
        requestDownloadCancel(event?.detail?.downloadId);
      } catch (error) {
        console.error('❌ Failed to process cancel event:', error);
      }
    });

    document.addEventListener(SKOOL_CONTROL_EVENTS.clear, () => {
      try {
        requestClearCompletedDownloads();
      } catch (error) {
        console.error('❌ Failed to process clear event:', error);
      }
    });

    document.addEventListener(SKOOL_CONTROL_EVENTS.cancelAll, () => {
      try {
        requestCancelAllDownloads();
      } catch (error) {
        console.error('❌ Failed to process cancel-all event:', error);
      }
    });

    controlEventsRegistered = true;
  } catch (error) {
    console.error('❌ Failed to register control event listeners:', error);
  }
}



ensureControlEventsRegistered();

// Prevent multiple executions
if (window.embeddedVideoDetectorLoaded) {
} else {
  window.embeddedVideoDetectorLoaded = true;

  // =================================================================================
  // MODULAR DETECTOR IMPORTS
  // =================================================================================
  let videoDetector;
  let circleDetector;
  
  const getExtensionModuleUrl = (relativePath) => {
    if (typeof chrome !== 'undefined' && chrome.runtime?.getURL) {
      return chrome.runtime.getURL(relativePath);
    }
    if (typeof browser !== 'undefined' && browser.runtime?.getURL) {
      return browser.runtime.getURL(relativePath);
    }
    throw new Error(`Extension runtime URL helper unavailable for ${relativePath}`);
  };

  // When the unpacked extension folder is moved, renamed or deleted while Chrome keeps the extension
  // loaded, Chrome still injects this script from memory but every import() of a detector fails to
  // fetch from disk. The raw browser error gives the customer no way to recover, so replace it.
  const EXTENSION_FILES_UNAVAILABLE = 'EXTENSION_FILES_UNAVAILABLE';
  const EXTENSION_FILES_UNAVAILABLE_MESSAGE =
    "Circle Downloader can't read its own files. This happens when the extension folder was moved, " +
    'renamed or deleted after it was added with "Load unpacked". ' +
    'Open chrome://extensions and click Reload on Circle Downloader (if you moved the folder, remove ' +
    'the extension and use "Load unpacked" on the folder where it is now), then refresh this page.';
  const isModuleFetchFailure = (error) =>
    /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i
      .test(String(error?.message || error || ''));
  const toModuleLoadError = (error) => {
    if (!isModuleFetchFailure(error)) return error;
    const friendly = new Error(EXTENSION_FILES_UNAVAILABLE_MESSAGE);
    friendly.code = EXTENSION_FILES_UNAVAILABLE;
    return friendly;
  };
  const annotateModuleLoadFailure = (response) => {
    if (!response || typeof response !== 'object' || response.success !== false) return response;
    if (response.error === EXTENSION_FILES_UNAVAILABLE_MESSAGE || isModuleFetchFailure(response.error)) {
      return { ...response, error: EXTENSION_FILES_UNAVAILABLE_MESSAGE, errorCode: EXTENSION_FILES_UNAVAILABLE };
    }
    return response;
  };

  const sendRuntimeMessageSafely = (message, responseHandler = null) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.runtime?.sendMessage) {
        throw new Error('Extension runtime is unavailable. Refresh this page after reloading the extension.');
      }

      chrome.runtime.sendMessage(message, (response) => {
        try {
          const runtimeError = chrome.runtime?.lastError;
          if (runtimeError) {
            console.warn('⚠️ Circle Downloader message failed:', runtimeError.message);
            return;
          }
          if (typeof responseHandler === 'function') {
            responseHandler(response);
          }
        } catch (error) {
          console.warn('⚠️ Circle Downloader response handling failed:', error);
        }
      });
      return true;
    } catch (error) {
      console.warn('⚠️ Circle Downloader extension context is stale. Refresh the page and try again.', error);
      return false;
    }
  };
  
  // Dynamic import to load the video detector modules
  const loadVideoDetectors = async () => {
    try {
      const moduleUrl = getExtensionModuleUrl('detectors/video-detector.js');
      const circleModuleUrl = getExtensionModuleUrl('detectors/circle-detector.js');
      const module = await import(moduleUrl);
      const circleModule = await import(circleModuleUrl);
      videoDetector = module;
      circleDetector = circleModule;
      console.log('📹 Video detector modules loaded successfully');

      try {
        const attachCircleButtons =
          circleDetector?.attachCircleDownloadButtons ||
          circleDetector?.default?.attachCircleDownloadButtons;
        const hostname = location.hostname || "";
        const shouldInitCircleButtons =
          isTopFrame &&
          (/(^|\\.)circle\\.so$/i.test(hostname) ||
            /(^|\\.)circle\\.com$/i.test(hostname) ||
            /\/c\//i.test(location.pathname || ""));

        if (
          shouldInitCircleButtons &&
          typeof attachCircleButtons === "function"
        ) {
          setTimeout(() => {
            try { attachCircleButtons(); } catch (error) {
              console.warn("⚠️ Failed to attach Circle buttons after detector load:", error);
            }
          }, 250);
          setTimeout(() => {
            try { attachCircleButtons(); } catch (_) {}
          }, 1500);
        }
      } catch (_) {}
    } catch (error) {
      console.error('❌ Failed to load video detector modules:', error);
      throw toModuleLoadError(error);
    }
  };

  // Initialize video detectors
  loadVideoDetectors().catch(error => {
    console.error('❌ Failed to initialize video detectors:', error);
  });

  // =================================================================================
  // INDEXEDDB HELPER (for Content Script) - Updated to match offscreen storage
  // =================================================================================
  const DB_NAME = "LoomDownloaderDB";
  const STORE_NAME = "fileStore";
  const DB_VERSION = 1;

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };

      request.onsuccess = (event) => {
        resolve(event.target.result);
      };

      request.onerror = (event) => {
        reject(event.target.error);
      };
    });
  }

  async function setSegment(key, value) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readwrite");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.put(value, key);

      // Wait for the entire transaction to complete, not just the request
      transaction.oncomplete = () => {
        resolve(true);
      };

      transaction.onerror = (event) => {
        reject(event.target.error);
      };

      request.onerror = (event) => {
        reject(event.target.error);
      };
    });
  }

  async function getSegment(key) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(STORE_NAME, "readonly");
      const store = transaction.objectStore(STORE_NAME);
      const request = store.get(key);
      request.onsuccess = (event) => resolve(event.target.result);
      request.onerror = (event) => reject(event.target.error);
    });
  }

  async function verifyAllSegments(downloadId, totalSegments) {
    console.error(
      `🔍🔍 VERIFY FUNCTION CALLED: ${totalSegments} segments, downloadId: ${downloadId}`
    );

    for (let i = 0; i < totalSegments; i++) {
      const segmentKey = `skool_segment_${downloadId}_${i}`;

      // Add detailed logging for first few segments
      if (i < 5) {
        console.error(`🔍 Checking segment ${i} with key: ${segmentKey}`);
      }

      const segmentData = await getSegment(segmentKey);

      if (!segmentData) {
        console.error(
          `❌ MISSING SEGMENT ${i}: key=${segmentKey}, data=${segmentData}`
        );
        throw new Error(
          `Segment ${i} not found in storage after download (key: ${segmentKey})`
        );
      }

      // Add detailed logging for first few segments
      if (i < 5) {
        console.error(
          `✅ Segment ${i} found: ${segmentData ? "YES" : "NO"}, size: ${
            segmentData ? segmentData.byteLength || segmentData.length : "N/A"
          }`
        );
      }
    }

    console.error(`✅ All ${totalSegments} segments verified successfully!`);
    return true;
  }

  // =================================================================================
  // VIDEO DETECTION WRAPPER FUNCTIONS
  // =================================================================================

  /**
   * Find the first available video using modular detectors
   */
  async function findFirstAvailableVideo() {
    // Wait for video detectors to be loaded
    if (!videoDetector) {
      await loadVideoDetectors();
    }

    try {
      console.log("🔍 Using modular video detection...");
      const detectedVideo = await videoDetector.detectVideoWithEnhancements();
      
      if (detectedVideo) {
        console.log("✅ Found video using modular detectors:", detectedVideo.platform);
        return detectedVideo;
      }
    } catch (error) {
      console.error("❌ Error in modular video detection:", error);
    }

    console.log("❌ No videos found");
    return null;
  }

  /**
   * Platform-specific detection wrapper functions
   */
  const findLoomEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('loom');
  };

  const findAllLoomEmbeds = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return allVideos.filter(video => video.platform === 'Loom');
  };

  const findVimeoEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('vimeo');
  };

  const extractVimeoPageInfo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('vimeo');
  };

  const findYouTubeEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('youtube');
  };

  const extractYouTubePageInfo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('youtube');
  };

  const findWistiaEmbed = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('wistia');
  };

  const findCircleVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('circle');
  };

  const findCircleNativeVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('circle');
  };

  const findAllCircleVideos = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return allVideos.filter(video => video.platform === 'Circle');
  };

  const findAllVideosForCirclePage = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return Array.isArray(allVideos)
      ? allVideos.filter((video) =>
          ["Circle", "Vimeo", "YouTube", "Wistia", "Loom", "Tella"].includes(video?.platform)
        )
      : [];
  };

  const sanitizeVideoInfoForMessage = (videoInfo) => {
    if (!videoInfo || typeof videoInfo !== 'object') {
      return videoInfo;
    }
    if (Array.isArray(videoInfo)) {
      return videoInfo.map((entry) => sanitizeVideoInfoForMessage(entry));
    }

    const clone = {};
    for (const [key, value] of Object.entries(videoInfo)) {
      if (key === 'element') continue;
      if (typeof Element !== 'undefined' && value instanceof Element) continue;
      if (typeof Node !== 'undefined' && value instanceof Node) continue;
      clone[key] = value;
    }
    return clone;
  };

  const decodeCircleAssetUrl = (value) => {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw) return "";
    try {
      return decodeURIComponent(raw);
    } catch (_) {
      return raw;
    }
  };

  const findCirclePostRoots = () => {
    const selectors = [
      '[data-testid="post-content-wrapper"]',
      '[data-testid="post-body"]',
      '.post__post',
      'article',
    ];

    for (const selector of selectors) {
      const roots = Array.from(document.querySelectorAll(selector)).filter(
        (root) =>
          root instanceof HTMLElement &&
          root.querySelector('media-theme, hls-video, img[src], p, h1, h2, h3, h4'),
      );
      if (roots.length) return roots;
    }

    return [];
  };

  const extractCirclePostMeta = (root) => {
    if (!(root instanceof HTMLElement)) {
      return { title: document.title || "Circle Post", permalink: window.location.href, owner: "" };
    }

    const titleEl =
      root.querySelector('h1 a[href*="/c/"], h2 a[href*="/c/"], h3 a[href*="/c/"], h4 a[href*="/c/"]') ||
      root.querySelector("h1, h2, h3, h4");
    const title = String(titleEl?.textContent || "").trim() || document.title || "Circle Post";
    const linkEl =
      titleEl?.closest?.('a[href*="/c/"]') ||
      root.querySelector('a[href*="/c/"]');
    const ownerEl = root.querySelector('a[href^="/u/"], [data-testid="member-name"]');

    return {
      title,
      permalink: linkEl?.href || window.location.href,
      owner: String(ownerEl?.textContent || "").trim(),
    };
  };

  const collectCircleImageAssets = (roots, excludedUrls = new Set()) => {
    const images = [];
    const seen = new Set();

    for (const root of roots) {
      const meta = extractCirclePostMeta(root);
      for (const img of Array.from(root.querySelectorAll('img[src]'))) {
        const src = decodeCircleAssetUrl(img.currentSrc || img.src || "");
        if (!src || seen.has(src) || excludedUrls.has(src)) continue;
        if (!/assets-v2\.circle\.so|cdn-media\.circle\.so/i.test(src)) continue;
        if (img.closest('a[href^="/u/"], button, [role="button"], media-theme, hls-video')) continue;

        const rect = img.getBoundingClientRect();
        const width = Math.round(rect.width || img.naturalWidth || 0);
        const height = Math.round(rect.height || img.naturalHeight || 0);
        if (width < 140 || height < 140) continue;

        seen.add(src);
        images.push({
          type: "image",
          title: meta.title,
          url: src,
          permalink: meta.permalink,
          source: "Circle image",
          owner: meta.owner,
          width,
          height,
        });
      }
    }

    return images;
  };

  const collectCircleTextAssets = (roots) => {
    const texts = [];
    const seen = new Set();

    for (const root of roots) {
      const meta = extractCirclePostMeta(root);
      const paragraphs = Array.from(root.querySelectorAll("p"))
        .map((node) => String(node.textContent || "").trim())
        .filter((text) => text.length > 20 && text !== meta.title);

      const combined = paragraphs.join("\n\n").trim();
      if (!combined) continue;

      const key = `${meta.permalink}::${combined}`;
      if (seen.has(key)) continue;
      seen.add(key);

      texts.push({
        type: "text",
        title: meta.title,
        text: combined,
        permalink: meta.permalink,
        source: "Circle post text",
        owner: meta.owner,
      });
    }

    return texts;
  };

  const CIRCLE_DOCUMENT_EXT_RE = /\.(pdf|docx?|xlsx?|csv|pptx?|zip|txt|rtf|json)(?:$|[?#])/i;
  const CIRCLE_DOCUMENT_NAME_RE = /\b([^\s<>:"/\\|?*]+\.(pdf|docx?|xlsx?|csv|pptx?|zip|txt|rtf|json))\b/i;

  const getNearestCircleMetaRoot = (node) => {
    if (!(node instanceof HTMLElement)) return null;
    return (
      node.closest('[data-testid="post-content-wrapper"], [data-testid="post-body"], .post__post, article, section') ||
      null
    );
  };

  const extractAssetSize = (textBlob) => {
    const match = String(textBlob || "").match(/(?:^|[^\d])(\d+(?:\.\d+)?\s?(KB|MB|GB))\b/i);
    return match?.[1] ? match[1].toUpperCase() : "";
  };

  const extractAssetFileName = (...values) => {
    for (const value of values) {
      const textMatch = String(value || "").match(/([^\s<>:"/\\|?*]+\.(pdf|docx?|xlsx?|csv|pptx?|zip|txt|rtf|json))(?:\b|(?=\d))/i);
      if (textMatch?.[1]) return textMatch[1].trim();

      try {
        const url = new URL(String(value || ""), window.location.href);
        const segment = decodeURIComponent(url.pathname.split("/").pop() || "").trim();
        if (segment && /\.(pdf|docx?|xlsx?|csv|pptx?|zip|txt|rtf|json)$/i.test(segment)) {
          return segment;
        }
      } catch (_) {}
    }

    return "";
  };

  const collectCircleDocumentAssets = (roots) => {
    const assets = [];
    const seen = new Set();
    const containers = roots.length
      ? Array.from(new Set([...roots, document.body].filter(Boolean)))
      : [document.body];

    for (const container of containers) {
      for (const link of Array.from(container.querySelectorAll('a[href]'))) {
        if (!(link instanceof HTMLAnchorElement)) continue;
        const href = decodeCircleAssetUrl(link.href || "");
        if (!href || seen.has(href)) continue;
        if (/^(javascript:|mailto:|tel:)/i.test(href)) continue;

        const textBlob = String(link.textContent || "")
          .replace(/\s+/g, " ")
          .trim();
        const card =
          link.closest('[data-testid="post-content-wrapper"], [data-testid="post-body"], .post__post, article, section, li, div') ||
          link.parentElement;
        const cardText = String(card?.textContent || textBlob || "")
          .replace(/\s+/g, " ")
          .trim();

        const hasFileHint =
          CIRCLE_DOCUMENT_EXT_RE.test(href) ||
          CIRCLE_DOCUMENT_NAME_RE.test(textBlob) ||
          CIRCLE_DOCUMENT_NAME_RE.test(cardText) ||
          (/assets-v2\.circle\.so|cdn-media\.circle\.so/i.test(href) &&
            /\b\d+(?:\.\d+)?\s?(KB|MB|GB)\b/i.test(cardText));

        if (!hasFileHint) continue;

        const meta = extractCirclePostMeta(getNearestCircleMetaRoot(link));
        const previewImg = card?.querySelector?.('img[src]') || null;
        const preview = decodeCircleAssetUrl(previewImg?.currentSrc || previewImg?.src || "");
        const fileName = extractAssetFileName(textBlob, cardText, preview, href);
        const fileSize = extractAssetSize(cardText);
        const fileType = fileName.includes(".")
          ? fileName.split(".").pop().toUpperCase()
          : (href.match(CIRCLE_DOCUMENT_EXT_RE)?.[1] || "FILE").toUpperCase();

        seen.add(href);
        assets.push({
          type: "asset",
          title: fileName || textBlob || meta.title || "Circle asset",
          fileName: fileName || "",
          fileType,
          fileSize,
          url: href,
          permalink: meta.permalink || window.location.href,
          source: "Circle asset",
          owner: meta.owner || "",
          preview,
        });
      }
    }

    return assets;
  };

  const extractCircleAssets = async () => {
    if (!videoDetector) await loadVideoDetectors();
    try {
      if (isTopFrame) {
        await attachCircleInlineButtonsDirect();
      }
    } catch (_) {}

    const roots = findCirclePostRoots();
    const rawVideos = await findAllVideosForCirclePage();
    const videos = (Array.isArray(rawVideos) ? rawVideos : []).map((video) => ({
      type: "video",
      title: video.postTitle || video.title || "Circle video",
      url: video.downloadUrl || video.src || video.url || "",
      downloadUrl: video.downloadUrl || "",
      src: video.src || "",
      poster: video.thumbnail || video.poster || "",
      permalink: video.postUrl || window.location.href,
      source: video.source || `${video.platform || "Circle"} video`,
      owner: video.owner || "",
      width: video.width || 0,
      height: video.height || 0,
      duration: video.duration || 0,
      id: video.id || "",
      platform: video.platform || "Circle",
    }));

    // Card-layout spaces show thumbnails without players, and a post modal may not have mounted its
    // player yet: add the space's posts' videos from Circle's API (circle-space-posts.js).
    const spacePosts = globalThis.SerpCircleSpacePosts;
    if (isTopFrame && spacePosts?.listSpaceVideos) {
      try {
        const listed = await spacePosts.listSpaceVideos({ location, document });
        const known = new Set(videos.map((video) => spacePosts.videoKey(video)).filter(Boolean));
        for (const video of listed.videos) {
          const key = spacePosts.videoKey(video);
          if (!key || known.has(key)) continue;
          known.add(key);
          videos.push(video);
        }
      } catch (error) {
        console.warn("[Circle Downloader] Circle space post listing failed:", error);
      }
    }

    const assets = collectCircleDocumentAssets(roots);
    const excludedImageUrls = new Set(
      [
        ...videos.flatMap((video) => [video.poster]),
        ...assets.map((asset) => asset.preview).filter(Boolean),
      ].filter(Boolean)
    );
    const images = collectCircleImageAssets(roots, excludedImageUrls);
    const texts = collectCircleTextAssets(roots);

    return {
      success: true,
      assets: {
        page: { url: window.location.href, title: document.title || "Circle" },
        counts: {
          videos: videos.length,
          images: images.length,
          texts: texts.length,
          assets: assets.length,
        },
        videos,
        images,
        texts,
        assets,
      },
    };
  };

  const buildCircleInlineVideoAssets = async () => {
    const rawVideos = await findAllVideosForCirclePage();
    return (Array.isArray(rawVideos) ? rawVideos : []).map((video) => ({
      type: "video",
      title: video.postTitle || video.title || "Circle video",
      url: video.downloadUrl || video.src || video.url || "",
      downloadUrl: video.downloadUrl || "",
      src: video.src || "",
      poster: video.thumbnail || video.poster || "",
      permalink: video.postUrl || window.location.href,
      source: video.source || `${video.platform || "Circle"} video`,
      owner: video.owner || "",
      width: video.width || 0,
      height: video.height || 0,
      duration: video.duration || 0,
      id: video.id || "",
      platform: video.platform || "Circle",
    }));
  };

  const attachCircleInlineButtonsDirect = async () => {
    const videos = await buildCircleInlineVideoAssets();
    const circleMediaSelector = 'media-theme, iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]';
    const wrappers = [];
    const seenWrappers = new Set();
    const addWrapper = (wrapper) => {
      if (!wrapper || seenWrappers.has(wrapper)) return;
      seenWrappers.add(wrapper);
      wrappers.push(wrapper);
    };

    Array.from(document.querySelectorAll('.group.relative.flex.flex-col'))
      .filter((wrapper) => wrapper.querySelector(circleMediaSelector))
      .forEach(addWrapper);

    Array.from(document.querySelectorAll(circleMediaSelector)).forEach((media) => {
      addWrapper(media.closest('.group.relative.flex.flex-col') || media.parentElement);
    });

    const claimedVideoIndexes = new Set();
    const claimVideo = (predicate) => {
      const index = videos.findIndex((video, candidateIndex) => {
        if (claimedVideoIndexes.has(candidateIndex)) return false;
        return predicate(video, candidateIndex);
      });
      if (index < 0) return null;
      claimedVideoIndexes.add(index);
      return videos[index];
    };
    const normalizeTitle = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();

    for (let wrapperIndex = 0; wrapperIndex < wrappers.length; wrapperIndex += 1) {
      const wrapper = wrappers[wrapperIndex];
      const postRoot =
        wrapper.closest('[data-testid="post-content-wrapper"], [data-testid="post-body"], .post__post, article');
      const meta = extractCirclePostMeta(postRoot);
      const loomFrame = wrapper.querySelector('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]');
      const loomId = loomFrame?.src?.match(/loom\.com\/(?:embed|share)\/([^?/#]+)/i)?.[1] || "";
      const metaTitle = normalizeTitle(meta.title);
      const videoAsset =
        claimVideo((video) => meta.permalink && video.permalink && video.permalink !== window.location.href && video.permalink === meta.permalink) ||
        claimVideo((video) => metaTitle && normalizeTitle(video.title) === metaTitle) ||
        claimVideo((video, candidateIndex) => candidateIndex === wrapperIndex) ||
        (videos.length === 1 && !claimedVideoIndexes.has(0) ? claimVideo((_, candidateIndex) => candidateIndex === 0) : null) ||
        (loomId
          ? {
              type: "video",
              title: meta.title || document.querySelector("h1, h2")?.textContent?.trim() || "Loom video",
              url: `https://www.loom.com/share/${loomId}`,
              downloadUrl: "",
              src: loomFrame.src,
              poster: "",
              permalink: window.location.href,
              source: "Loom embed",
              owner: "",
              width: 0,
              height: 0,
              duration: 0,
              id: loomId,
              platform: "Loom",
            }
          : null) ||
        null;

      if (!videoAsset) continue;

      wrapper.style.setProperty("position", "relative", "important");
      wrapper.style.setProperty("overflow", "visible", "important");

      const existing = wrapper.querySelector('div[data-skool-dl-btn]');
      if (existing) continue;

      const container = document.createElement("div");
      container.setAttribute("data-skool-dl-btn", "circle-inline");
      container.style.setProperty("position", "absolute", "important");
      container.style.setProperty("top", "8px", "important");
      container.style.setProperty("right", "8px", "important");
      container.style.setProperty("z-index", "2147483647", "important");
      container.style.setProperty("pointer-events", "auto", "important");

      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Download";
      button.style.setProperty("pointer-events", "auto", "important");
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        sendRuntimeMessageSafely({
          action: "downloadVideo",
          videoInfo: videoAsset,
          asset: videoAsset,
        });
      });

      container.appendChild(button);
      wrapper.appendChild(container);
    }
  };

  let circleInlineAttachTimer = null;

  const scheduleCircleInlineAttach = (delay = 120) => {
    const circleHost = /(?:circle\.so|circle\.com)/i.test(location.hostname || "");
    const circleLesson = /^\/c\/[^/]+\/sections\/[^/]+\/lessons\/[^/?#]+/i.test(location.pathname || "");
    if (!isTopFrame || (!circleHost && !circleLesson)) {
      return;
    }
    if (circleInlineAttachTimer) {
      clearTimeout(circleInlineAttachTimer);
    }
    circleInlineAttachTimer = setTimeout(() => {
      circleInlineAttachTimer = null;
      void attachCircleInlineButtonsDirect().catch((error) => {
        console.warn("⚠️ Circle inline button attach failed:", error);
      });
    }, delay);
  };

  const findTellaVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('tella');
  };

  const findAllTellaVideos = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return allVideos.filter(video => video.platform === 'Tella');
  };

  const findSkoolNativeVideo = async () => {
    if (!videoDetector) await loadVideoDetectors();
    return await videoDetector.detectVideoWithEnhancements('skool');
  };

  const findAllSkoolNativeVideos = async () => {
    if (!videoDetector) await loadVideoDetectors();
    const allVideos = await videoDetector.detectAllVideos();
    return allVideos.filter(video => video.platform === 'Skool');
  };

  // =================================================================================
  // THUMBNAIL FETCHING (FROM CONTENT SCRIPT - NO CORS ISSUES)
  // =================================================================================

  const THUMBNAIL_CACHE_TTL_MS = 60 * 1000;
  const thumbnailResultCache = new Map();
  const thumbnailRequestInFlight = new Map();

  function getThumbnailCacheKey(url) {
    if (typeof url !== "string") return "";
    try {
      return new URL(url, window.location.href).href;
    } catch (_) {
      return url;
    }
  }

  function getCachedThumbnailResult(cacheKey) {
    const cached = thumbnailResultCache.get(cacheKey);
    if (!cached) return null;
    if (Date.now() - cached.timestamp > THUMBNAIL_CACHE_TTL_MS) {
      thumbnailResultCache.delete(cacheKey);
      return null;
    }
    return cached.result;
  }

  function setCachedThumbnailResult(cacheKey, result) {
    if (!cacheKey || !result || !result.success || !result.dataUrl) return;
    thumbnailResultCache.set(cacheKey, {
      timestamp: Date.now(),
      result,
    });
  }

  /**
   * Fetches thumbnail from content script context to avoid CORS issues
   * @param {string} url - The thumbnail URL to fetch
   * @returns {Object} Result object with success/failure info and dataUrl
   */
  async function fetchThumbnailFromContentScript(url) {
    const cacheKey = getThumbnailCacheKey(url);
    if (cacheKey) {
      const cached = getCachedThumbnailResult(cacheKey);
      if (cached) {
        return { ...cached, cached: true };
      }
      const inFlight = thumbnailRequestInFlight.get(cacheKey);
      if (inFlight) {
        return inFlight;
      }
    }

    const started = performance.now();
    const resultBase = { source: "content-script", url };

    const run = (async () => {
      try {
        console.log("Content Script: Fetching thumbnail:", url);

        // Cross-origin thumbnail requests frequently fail in content scripts on CSP-heavy pages.
        // Route these straight to background proxy to avoid repeated noisy fetch-throw warnings.
        let isCrossOrigin = false;
        try {
          const targetUrl = new URL(url, window.location.href);
          isCrossOrigin = targetUrl.origin !== window.location.origin;
        } catch (_) {}
        if (isCrossOrigin) {
          const proxied = await proxyThumbnailFallback(
            url,
            "cross-origin-direct-skip",
            "cross-origin request routed to proxy",
            started,
            resultBase
          );
          if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
          return proxied;
        }

        let response;
        try {
          response = await fetch(url, { method: "GET", mode: "cors", cache: "no-store" });
        } catch (networkErr) {
          // Network / CSP / CORS failure at fetch level
          console.warn("Fetch threw before response (likely CORS/CSP). Will attempt background proxy.", networkErr);
          const proxied = await proxyThumbnailFallback(
            url,
            "fetch-throw",
            networkErr?.message || String(networkErr),
            started,
            resultBase
          );
          if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
          return proxied;
        }

        if (!response || !response.ok) {
          const statusInfo = response ? `HTTP ${response.status} ${response.statusText}` : "NO_RESPONSE";
          console.warn("Thumbnail fetch non-OK in content script:", statusInfo, "attempting background proxy");
          const proxied = await proxyThumbnailFallback(url, "non-ok", statusInfo, started, resultBase);
          if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
          return proxied;
        }

        let blob;
        try {
          blob = await response.blob();
        } catch (blobErr) {
          console.warn("Could not read blob (maybe opaque/blocked). Falling back to proxy.", blobErr);
          const proxied = await proxyThumbnailFallback(
            url,
            "blob-read-failed",
            blobErr?.message || String(blobErr),
            started,
            resultBase
          );
          if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
          return proxied;
        }

        const reader = new FileReader();
        return await new Promise((resolve) => {
          reader.onload = () => {
            const elapsed = Math.round(performance.now() - started);
            const successResult = { success: true, dataUrl: reader.result, elapsed, ...resultBase };
            if (cacheKey) setCachedThumbnailResult(cacheKey, successResult);
            resolve(successResult);
          };
          reader.onerror = () => {
            proxyThumbnailFallback(
              url,
              "filereader-error",
              "FileReader failed",
              started,
              resultBase
            ).then((proxied) => {
              if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
              resolve(proxied);
            });
          };
          reader.readAsDataURL(blob);
        });
      } catch (error) {
        const proxied = await proxyThumbnailFallback(
          url,
          "unexpected",
          error?.message || String(error),
          started,
          resultBase
        );
        if (cacheKey) setCachedThumbnailResult(cacheKey, proxied);
        return proxied;
      } finally {
        if (cacheKey) thumbnailRequestInFlight.delete(cacheKey);
      }
    })();

    if (cacheKey) {
      thumbnailRequestInFlight.set(cacheKey, run);
    }
    return run;
  }

  async function proxyThumbnailFallback(url, reason, detail, started, meta) {
    try {
      const proxyStart = performance.now();
      const resp = await chrome.runtime.sendMessage({ action: 'loadThumbnailProxy', url });
      const elapsed = Math.round(performance.now() - started);
      if (resp && resp.success) {
        console.log(`🖼️ Proxy fallback success after content failure (${reason}) in ${elapsed}ms`);
        return { success: true, dataUrl: resp.dataUrl, fallback: true, reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
      }
      console.warn('⚠️ Proxy fallback failed:', resp?.error);
      return { success: false, error: resp?.error || 'Proxy fallback failed', reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
    } catch (e) {
      const elapsed = Math.round(performance.now() - started);
      console.error('❌ Proxy fallback threw:', e);
      return { success: false, error: e?.message || String(e), reason, detail, elapsed, ...meta, source: 'proxy-fallback' };
    }
  }

  // =================================================================================
  // SKOOL VIDEO DIRECT DOWNLOAD (AUTHENTICATED CONTENT SCRIPT APPROACH)
  // =================================================================================

  // Global state for tracking active downloads
  const activeSkoolDownloads = new Map();

  class ConcurrencyLimiter {
    constructor(maxConcurrent = 20) {
      this.maxConcurrent = maxConcurrent;
      this.running = 0;
      this.queue = [];
    }

    async add(task) {
      return new Promise((resolve, reject) => {
        this.queue.push({
          task,
          resolve,
          reject,
        });
        this.process();
      });
    }

    async process() {
      if (this.running >= this.maxConcurrent || this.queue.length === 0) {
        return;
      }

      this.running++;
      const { task, resolve, reject } = this.queue.shift();

      try {
        const result = await task();
        resolve(result);
      } catch (error) {
        reject(error);
      } finally {
        this.running--;
        this.process();
      }
    }
  }

  // Create concurrency limiter for segment downloads
  const downloadLimiter = new ConcurrencyLimiter(20);

  // Universal authenticated fetch function
  async function authenticatedFetch(url, options = {}) {
    const urlObj = new URL(url);
    // Use the full page URL as referrer to satisfy strict hotlink checks
    const referrer = location.href;
    const baseInit = {
      method: options.method || 'GET',
      // IMPORTANT: avoid adding non-safelisted headers to prevent CORS preflight
      headers: options.headers || undefined,
      body: options.body,
      mode: 'cors',
      cache: 'no-store',
      referrer,
      referrerPolicy: 'strict-origin-when-cross-origin',
      signal: options.signal
    };

    const tryOnce = async (creds) => {
      const init = { ...baseInit, credentials: creds };
      console.log(`🔗 Fetching ${urlObj.hostname} with credentials=${creds}`);
      const resp = await fetch(url, init);
      return resp;
    };

    try {
      // First attempt: minimal CORS footprint (no cookies)
      let response = await tryOnce('omit');
      if (!response.ok) {
        console.warn(`⚠️ First fetch not OK (${response.status}). Retrying with credentials: include`);
        // Retry with cookies included (some streams require auth cookies)
        response = await tryOnce('include');
      }
      if (!response.ok) {
        console.error('❌ Fetch failed after retries:', response.status, response.statusText);
        throw new Error(`Fetch failed: ${response.status} ${response.statusText}`);
      }
      return response;
    } catch (err) {
      // Handle network/CORS rejections (TypeError: Failed to fetch)
      console.warn('⚠️ Fetch threw before response (likely CORS). Retrying with credentials: include');
      try {
        const resp2 = await tryOnce('include');
        if (!resp2.ok) {
          console.error('❌ Fetch with credentials still failed:', resp2.status, resp2.statusText);
          throw new Error(`Fetch failed (with credentials): ${resp2.status} ${resp2.statusText}`);
        }
        return resp2;
      } catch (finalErr) {
        console.error('❌ authenticatedFetch final error:', finalErr);
        throw finalErr;
      }
    }
  }

  async function downloadSkoolVideoFromContentScript(m3u8Url, fileName) {
    console.log("🎬 Starting Skool video download:", { m3u8Url: m3u8Url.substring(0, 100) + "...", fileName });
    
    const downloadId = `skool_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    console.log("📥 Download ID:", downloadId);
    
    const abortController = new AbortController();
    activeSkoolDownloads.set(downloadId, {
      status: 'starting',
      progress: 0,
      fileName: fileName,
      startTime: Date.now(),
      abortController
    });

    try {
      // Show download progress immediately
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: "Starting download..."
      });

      // Step 1: Fetch and parse the M3U8 manifest
      console.log("📋 Step 1: Fetching M3U8 manifest...");
      const manifestResponse = await authenticatedFetch(m3u8Url, { signal: abortController.signal });
      const manifestText = await manifestResponse.text();
      console.log("✅ Manifest fetched successfully");
      console.log("📋 Manifest preview:", manifestText.substring(0, 200) + "...");

      // Parse segment URLs from manifest
      const segmentLines = manifestText.split('\n').filter(line => 
        line && !line.startsWith('#') && line.trim().length > 0
      );
      
      if (segmentLines.length === 0) {
        throw new Error("No video segments found in M3U8 manifest");
      }

      console.log(`📊 Found ${segmentLines.length} video segments`);
      const totalSegments = segmentLines.length;

      // Update progress
      chrome.runtime.sendMessage({
        type: "showDownloadProgress", 
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: totalSegments,
        progress: 0,
        status: `Found ${totalSegments} segments`
      });

      // Step 2: Download all segments
      console.log("🎬 Step 2: Downloading video segments...");
      let completedSegments = 0;

      const segmentPromises = segmentLines.map((segmentUrl, index) => {
        return downloadLimiter.add(async () => {
          try {
            // Make segment URL absolute if needed
            const fullSegmentUrl = segmentUrl.startsWith('http') ? 
              segmentUrl : 
              new URL(segmentUrl, m3u8Url).href;

            const segmentResponse = await authenticatedFetch(fullSegmentUrl, { signal: abortController.signal });
            const segmentData = await segmentResponse.arrayBuffer();
            
            // Store segment in IndexedDB
            const segmentKey = `skool_segment_${downloadId}_${index}`;
            await setSegment(segmentKey, segmentData);
            
            completedSegments++;
            const progress = Math.round((completedSegments / totalSegments) * 100);
            
            console.log(`✅ Segment ${index + 1}/${totalSegments} downloaded (${progress}%)`);
            
            // Update progress
            chrome.runtime.sendMessage({
              type: "showDownloadProgress",
              downloadId: downloadId,
              filename: fileName,
              downloaded: completedSegments,
              total: totalSegments,
              progress: progress,
              status: `Downloaded ${completedSegments}/${totalSegments} segments`
            });

            return segmentData;
          } catch (error) {
            console.error(`❌ Failed to download segment ${index}:`, error);
            throw error;
          }
        });
      });

      // Wait for all segments to download
      await Promise.all(segmentPromises);
      
      // if aborted, subsequent fetches would have thrown; no extra check needed

      console.log("✅ All segments downloaded successfully");

      // Step 3: Verify all segments are in storage
      console.log("🔍 Step 3: Verifying all segments...");
      await verifyAllSegments(downloadId, totalSegments);

      // Step 4: Combine segments and trigger download
      console.log("🔗 Step 4: Combining segments and triggering download...");
      
      const allSegments = [];
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `skool_segment_${downloadId}_${i}`;
        const segmentData = await getSegment(segmentKey);
        if (segmentData) {
          allSegments.push(new Uint8Array(segmentData));
        }
      }

      // Combine all segments into one file
      const totalLength = allSegments.reduce((sum, segment) => sum + segment.length, 0);
      const combinedVideo = new Uint8Array(totalLength);
      let offset = 0;
      
      for (const segment of allSegments) {
        combinedVideo.set(segment, offset);
        offset += segment.length;
      }

      console.log(`📁 Combined video file size: ${(combinedVideo.length / 1024 / 1024).toFixed(2)} MB`);

      // Create blob and download
      const videoBlob = new Blob([combinedVideo], { type: 'video/mp4' });
      const downloadUrl = URL.createObjectURL(videoBlob);

      // Create download link and click it
      const downloadLink = document.createElement('a');
      downloadLink.href = downloadUrl;
      downloadLink.download = fileName || 'skool_video.mp4';
      document.body.appendChild(downloadLink);
      downloadLink.click();
      document.body.removeChild(downloadLink);

      // Clean up object URL
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 60000);

      // Clean up segments from storage
      console.log("🧹 Cleaning up temporary segments...");
      for (let i = 0; i < totalSegments; i++) {
        const segmentKey = `skool_segment_${downloadId}_${i}`;
        try {
          const db = await openDB();
          const transaction = db.transaction(STORE_NAME, "readwrite");
          const store = transaction.objectStore(STORE_NAME);
          store.delete(segmentKey);
        } catch (error) {
          console.warn(`Warning: Could not clean up segment ${i}:`, error);
        }
      }

      // Update final progress
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: totalSegments,
        total: totalSegments,
        progress: 100,
        status: "Download completed!"
      });

      activeSkoolDownloads.delete(downloadId);
      console.log("🎉 Skool video download completed successfully!");

    } catch (error) {
      console.error("❌ Skool video download failed:", error);
      
      // Update progress to show cancellation or error
      const statusMsg = (error && error.name === 'AbortError') ? 'Download cancelled' : `Download failed: ${error.message}`;
      chrome.runtime.sendMessage({
        type: "showDownloadProgress",
        downloadId: downloadId,
        filename: fileName,
        downloaded: 0,
        total: 0,
        progress: 0,
        status: statusMsg
      });

      activeSkoolDownloads.delete(downloadId);
      throw error;
    }
  }

  // =================================================================================
  // DOWNLOAD MANAGER INTEGRATION
  // =================================================================================
  let downloadManager, compatLayer;
  let createModularDownloadManager, createCompatibilityLayer;
  
  // Dynamic import to load the download manager integration helper
  const loadDownloadManager = async () => {
    try {
      const moduleUrl = getExtensionModuleUrl('download-manager/integration-helper.js');
      const module = await import(moduleUrl);
      createModularDownloadManager = module.createModularDownloadManager;
      createCompatibilityLayer = module.createCompatibilityLayer;
      console.log('📥 Download manager integration helper loaded successfully');
    } catch (error) {
      console.error('❌ Failed to load download manager integration helper:', error);
      throw toModuleLoadError(error);
    }
  };

  const initializeDownloadManager = async () => {
    if (downloadManager && compatLayer) return { downloadManager, compatLayer };

    try {
      await loadDownloadManager();
      // Create the modular download manager with integration helper
      downloadManager = createModularDownloadManager();
      // Create compatibility layer for existing API
      compatLayer = createCompatibilityLayer(downloadManager);
      console.log('📥 Skool download manager initialized with compatibility layer');
      return { downloadManager, compatLayer };
    } catch (error) {
      console.error('❌ Failed to initialize download manager:', error);
      throw error;
    }
  };

  // Global variables for compatibility (inside execution guard)
  let activeDownloads, downloadManagerPanel, isDownloadManagerCollapsed;
  let showDownloadManager, hideDownloadManager, toggleDownloadManager;
  let showDownloadProgress, hideDownloadProgress;
  let updateDownloadManagerHeader;

  // Setup compatibility layer after initialization
  const setupCompatibilityLayer = async () => {
    if (!isTopFrame) {
      if (!showDownloadProgress) {
        activeDownloads = new Map();
        downloadManagerPanel = null;
        isDownloadManagerCollapsed = false;
        showDownloadManager = () => {};
        hideDownloadManager = () => {};
        toggleDownloadManager = () => false;
        showDownloadProgress = async () => {};
        hideDownloadProgress = async () => {};
        updateDownloadManagerHeader = () => {};
      }
      return { downloadManager: null, compatLayer: { showDownloadProgress } };
    }

    // Return early if already set up
    if (showDownloadProgress && window.globalDownloadManager && document.getElementById('skool-download-manager')) {
      console.log('📥 Download manager compatibility layer already set up');
      return { downloadManager: window.globalDownloadManager, compatLayer: { showDownloadProgress } };
    }
    
    // If we have a global download manager but not the compatibility layer, just set it up
    if (window.globalDownloadManager && !showDownloadProgress) {
      console.log('📥 Global download manager exists, setting up compatibility layer only');
      downloadManager = window.globalDownloadManager;
      compatLayer = createCompatibilityLayer(downloadManager);
    } else {
      // Create new download manager if none exists
      const result = await initializeDownloadManager();
      downloadManager = result.downloadManager;
      compatLayer = result.compatLayer;
    }
    
    // Set global download manager for window functions to use
    window.globalDownloadManager = downloadManager;
    
    // Assign all compatibility functions and variables
    activeDownloads = compatLayer.activeDownloads;
    downloadManagerPanel = compatLayer.downloadManagerPanel;
    isDownloadManagerCollapsed = compatLayer.isDownloadManagerCollapsed;
    
    // Assign compatibility functions (local variables)
    showDownloadManager = compatLayer.showDownloadManager;
    hideDownloadManager = compatLayer.hideDownloadManager;
    toggleDownloadManager = compatLayer.toggleDownloadManager;
    showDownloadProgress = compatLayer.showDownloadProgress;
    hideDownloadProgress = compatLayer.hideDownloadProgress;
    updateDownloadManagerHeader = compatLayer.updateDownloadManagerHeader;
    
    // Log that compatibility layer is ready
    console.log('✅ Compatibility layer loaded - modular download manager ready');
    console.log('✅ Updated window functions with download manager instance');
  };

  // Global initialization: show / manage the download manager on ALL domains.
  // Rationale: circle-related content can appear on arbitrary custom domains; autoShowOnDownload
  // ensures the panel only becomes visible when there is activity. This keeps behavior consistent
  // everywhere while avoiding domain maintenance.
  if (isTopFrame) {
    setTimeout(() => {
    const panels = document.querySelectorAll('#skool-download-manager');
    if (panels.length > 1) {
      console.log(`🧹 Found ${panels.length} duplicate download manager panels during startup, removing extras`);
      for (let i = 1; i < panels.length; i++) {
        panels[i].remove();
        console.log(`🧹 Removed duplicate startup panel ${i}`);
      }
    }
  }, 1000);

    setupCompatibilityLayer().catch(error => {
      console.error('Failed to auto-initialize download manager:', error);
    });
    if (/(?:circle\.so|circle\.com)/i.test(location.hostname || "")) {
      setTimeout(() => scheduleCircleInlineAttach(0), 400);
      setTimeout(() => scheduleCircleInlineAttach(0), 1200);
      setTimeout(() => scheduleCircleInlineAttach(0), 2600);
      window.addEventListener("scroll", () => scheduleCircleInlineAttach(120), { passive: true });
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "visible") {
          scheduleCircleInlineAttach(80);
        }
      });
    }
  } else {
    console.log('Iframe context detected, skipping download manager UI initialization');
  }

  // =================================================================================
  // DYNAMIC CONTENT DETECTION
  // =================================================================================

  function checkForNewVideos() {
    findFirstAvailableVideo().then((videoInfo) => {
      const attachCircleButtons =
        circleDetector?.attachCircleDownloadButtons ||
        circleDetector?.default?.attachCircleDownloadButtons;
      if (
        isTopFrame &&
        /(?:circle\\.so|circle\\.com)/i.test(location.hostname || "") &&
        typeof attachCircleButtons === "function"
      ) {
        try { attachCircleButtons(); } catch (error) {
          console.warn("⚠️ Circle overlay attach during detection failed:", error);
        }
        scheduleCircleInlineAttach(60);
      }

      if (videoInfo) {
        console.log(
          `🎬 Detected ${videoInfo.platform} video:`,
          videoInfo.title
        );
        try {
          // Normalize thumbnail for Circle (poster attribute)
          if (videoInfo.platform === 'Circle' && !videoInfo.thumbnail && videoInfo.poster) {
            videoInfo.thumbnail = videoInfo.poster;
          }
          // Send message to background script with video details
          sendRuntimeMessageSafely({
            type: "videoDetected",
            videoInfo: videoInfo,
            url: window.location.href,
            title: document.title,
            timestamp: Date.now(),
          });
        } catch (error) {
          console.error("❌ Failed to send video detection message:", error);
        }
      }
    }).catch((error) => {
      console.error("❌ Error in video detection:", error);
    });
  }

  // Initial check
  setTimeout(() => {
    console.log("🔍 Performing initial video detection...");
    checkForNewVideos();
  }, 1000);

  // Check for new videos when DOM changes
  const observer = new MutationObserver((mutations) => {
    let shouldCheck = false;
    mutations.forEach((mutation) => {
      if (mutation.type === "childList" && mutation.addedNodes.length > 0) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            // Check for video-related elements
            if (
              node.tagName === "VIDEO" ||
              node.tagName === "IFRAME" ||
              node.tagName === "MEDIA-THEME" ||
              node.tagName === "HLS-VIDEO" ||
              node.querySelector &&
              (node.querySelector("video") ||
                node.querySelector("iframe") ||
                node.querySelector("media-theme") ||
                node.querySelector("hls-video"))
            ) {
              shouldCheck = true;
              break;
            }
          }
        }
      }
    });

    if (shouldCheck) {
      console.log("🔄 DOM change detected, rechecking for videos...");
      scheduleCircleInlineAttach(100);
      setTimeout(checkForNewVideos, 500);
    }
  });

  observer.observe(document.body, {
    childList: true,
    subtree: true,
  });

  // =================================================================================
  // MESSAGE HANDLING
  // =================================================================================

  chrome.runtime.onMessage.addListener((request, sender, rawSendResponse) => {
    const sendResponse = (response) => rawSendResponse(annotateModuleLoadFailure(response));
    // Support both request.action (legacy) and request.type (new)
    const messageType = request.action || request.type;
    console.log("📨 Content Script: Received message:", messageType);

    (async () => {
      try {
        switch (messageType) {
          case "detectVideo":
            const videoInfo = await findFirstAvailableVideo();
            if (videoInfo) {
              console.log("✅ Video detected:", videoInfo.platform);
              sendResponse({ success: true, videoInfo: videoInfo });
            } else {
              console.log("❌ No video detected");
              sendResponse({ success: false, error: "No video found" });
            }
            break;

          // IMPORTANT: Do not handle downloadVideo in content script.
          // The background script manages all downloads to avoid large in-memory buffers.
          // Intentionally no-op here so background routing handles the request.
          case "downloadVideo":
            return; // let background listener handle this action exclusively

          case "showDownloadProgress":
            console.log("Content Script: Received showDownloadProgress request:", request);

            if (!isTopFrame) {
              sendResponse({ success: true, skipped: "iframe" });
              break;
            }
            
            // Ensure download manager is initialized before using it
            try {
              await setupCompatibilityLayer();
              // Do NOT force expansion on every progress tick; expansion is handled
              // once on download start via the manager's 'downloadAdded' event.
              
              // Show download progress in side panel
              if (showDownloadProgress) {
                await showDownloadProgress(
                  request.downloadId,
                  request.filename,
                  request.downloaded,
                  request.total,
                  request.progress,
                  request.status
                );
              } else {
                console.warn("⚠️ showDownloadProgress function not available after initialization");
              }
              
              sendResponse({ success: true });
            } catch (error) {
              console.error("❌ Failed to initialize download manager for showDownloadProgress:", error);
              sendResponse({ success: false, error: "Failed to initialize download manager" });
            }
            return true;

          case "findLoomEmbed":
            const loomEmbed = await findLoomEmbed();
            sendResponse(loomEmbed);
            break;

          case "findVimeoEmbed":
            const vimeoEmbed = await findVimeoEmbed();
            sendResponse(vimeoEmbed);
            break;

          case "findSkoolNativeVideo":
            const skoolNativeVideo = await findSkoolNativeVideo();
            if (skoolNativeVideo) {
              sendResponse({ success: true, embedInfo: skoolNativeVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "cancelDownload":
            console.log("🚫 Content Script: Received cancel download request:", request.downloadId);
            if (activeSkoolDownloads.has(request.downloadId)) {
              try {
                const d = activeSkoolDownloads.get(request.downloadId);
                d?.abortController?.abort();
              } catch (_) {}
              activeSkoolDownloads.delete(request.downloadId);
            }
            sendResponse({ success: true });
            break;

          case "extractSkoolVideoInfo":
            console.log("🔍 Content Script: Extracting Skool video info");
            try {
              const skoolVideo = await findSkoolNativeVideo();
              if (skoolVideo) {
                console.log("✅ Found Skool video info:", skoolVideo);
                sendResponse({ success: true, videoInfo: skoolVideo });
              } else {
                console.log("❌ No Skool video found");
                sendResponse({ success: false, error: "No Skool video found" });
              }
            } catch (error) {
              console.error("❌ Error extracting Skool video info:", error);
              sendResponse({ success: false, error: error.message });
            }
            break;

          case "getVideoInfo":
            const videoInfoResult = sanitizeVideoInfoForMessage(await findFirstAvailableVideo());
            sendResponse({
              success: !!videoInfoResult,
              videoInfo: videoInfoResult,
              data: videoInfoResult,
            });
            break;

          case "getAllLoomEmbeds":
            const allLoomEmbeds = await findAllLoomEmbeds();
            sendResponse({
              success: true,
              data: allLoomEmbeds,
            });
            break;

          case "findYouTubeEmbed":
            const youtubeEmbed = sanitizeVideoInfoForMessage(await findYouTubeEmbed());
            sendResponse(youtubeEmbed);
            break;

          case "findWistiaEmbed":
            const wistiaEmbed = sanitizeVideoInfoForMessage(await findWistiaEmbed());
            sendResponse(wistiaEmbed);
            break;

          case "findCircleVideo":
            const circleVideo = sanitizeVideoInfoForMessage(await findCircleVideo());
            sendResponse(circleVideo);
            break;

          case "findTellaVideo":
            const tellaVideo = sanitizeVideoInfoForMessage(await findTellaVideo());
            if (tellaVideo) {
              sendResponse({ success: true, embedInfo: tellaVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "getAllCircleVideos":
            const allCircleVideos = sanitizeVideoInfoForMessage(await findAllCircleVideos());
            sendResponse(allCircleVideos);
            break;

          case "extractCircleAssets":
            sendResponse(await extractCircleAssets());
            break;

          case "detectCirclePage": {
            // The popup asks this for pages whose URL is not on circle.so/circle.com (custom domains).
            const markers = globalThis.SerpCirclePageMarkers?.detectCirclePage(document, location)
              || { isCircle: false, reasons: [] };
            sendResponse({ success: true, isCircle: !!markers.isCircle, reasons: markers.reasons || [] });
            break;
          }

          case "attachCircleDownloadButtons":
            try {
              if (!videoDetector) {
                await loadVideoDetectors();
              }
              if (isTopFrame) {
                await attachCircleInlineButtonsDirect();
                setTimeout(() => {
                  void attachCircleInlineButtonsDirect().catch(() => {});
                }, 250);
                setTimeout(() => {
                  void attachCircleInlineButtonsDirect().catch(() => {});
                }, 900);
              }
              sendResponse({ success: true });
            } catch (error) {
              sendResponse({ success: false, error: error?.message || String(error) });
            }
            break;

          case "getAllTellaVideos":
            const allTellaVideos = sanitizeVideoInfoForMessage(await findAllTellaVideos());
            sendResponse(allTellaVideos);
            break;

          case "getAllSkoolNativeVideos":
            const allSkoolNativeVideos = sanitizeVideoInfoForMessage(await findAllSkoolNativeVideos());
            sendResponse(allSkoolNativeVideos);
            break;

          case "findCircleNativeVideo":
            const circleNativeVideo = sanitizeVideoInfoForMessage(await findCircleNativeVideo());
            if (circleNativeVideo) {
              sendResponse({ success: true, embedInfo: circleNativeVideo });
            } else {
              sendResponse({ success: false, embedInfo: null });
            }
            break;

          case "fetchThumbnail":
            console.log("🖼️ Content Script: Received fetchThumbnail request for:", request.url);
            fetchThumbnailFromContentScript(request.url)
              .then((result) => {
                console.log("🖼️ Content Script: Sending thumbnail response:", result.success ? "SUCCESS" : "FAILED");
                sendResponse(result);
              })
              .catch((error) => {
                console.error("❌ Content Script: Thumbnail fetch failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          case "proxyAuthenticatedRequest":
            console.log("🔗 Content Script: Received proxyAuthenticatedRequest for:", request.url?.substring(0, 100) + "...");
            authenticatedFetch(request.url, request.options)
              .then(async (response) => {
                const status = response.status;
                const statusText = response.statusText;
                const contentType = response.headers?.get('content-type') || '';
                let arrayBuffer = new ArrayBuffer(0);
                try { arrayBuffer = await response.arrayBuffer(); } catch (_) {}
                const size = arrayBuffer.byteLength || 0;
                const bytes = new Uint8Array(arrayBuffer);
                const requestedResponseType = request.responseType || '';
                const isLikelyTextResponse =
                  requestedResponseType === 'text' ||
                  (requestedResponseType !== 'binary' && (
                  /\.m3u8(?:[?#].*)?$/i.test(request.url || '') ||
                  /^text\//i.test(contentType) ||
                  /application\/(?:vnd\.apple\.mpegurl|x-mpegurl|json|xml)/i.test(contentType) ||
                  /audio\/mpegurl/i.test(contentType) ||
                  /\+(?:json|xml)/i.test(contentType)
                  ));
                const bytesToBase64 = (inputBytes) => {
                  if (!inputBytes?.length) {
                    return '';
                  }
                  let binary = '';
                  const chunkSize = 0x8000;
                  for (let index = 0; index < inputBytes.length; index += chunkSize) {
                    const chunk = inputBytes.subarray(index, index + chunkSize);
                    binary += String.fromCharCode(...chunk);
                  }
                  return btoa(binary);
                };
                const responsePayload = isLikelyTextResponse
                  ? {
                      dataType: 'text',
                      data: new TextDecoder().decode(arrayBuffer),
                    }
                  : {
                      dataType: 'base64',
                      data: bytesToBase64(bytes),
                      byteLength: size,
                    };
                if (!response.ok) {
                  console.warn("⚠️ Content Script: Proxied request non-OK:", status, statusText, "size:", size);
                  sendResponse({
                    success: false,
                    status,
                    statusText,
                    contentType,
                    ...responsePayload,
                    error: `HTTP ${status} ${statusText}`
                  });
                  return;
                }
                console.log("✅ Content Script: Proxied request OK:", status, statusText, "size:", size);
                sendResponse({
                  success: true,
                  contentType,
                  ...responsePayload,
                  status,
                  statusText
                });
              })
              .catch((error) => {
                console.error("❌ Content Script: Proxied request failed:", error);
                sendResponse({
                  success: false,
                  error: error.message || error,
                });
              });
            return true; // Keep message channel open for async response

          default:
            console.log("❓ Unknown message type:", messageType);
            sendResponse({ success: false, error: "Unknown message type" });
        }
      } catch (error) {
        console.error("❌ Error handling message:", error);
        sendResponse({ success: false, error: error.message });
      }
    })();

    return true; // Keep message channel open for async response
  });

  // =================================================================================
  // DOWNLOAD STATUS SYNC
  // =================================================================================

  // Cross-tab sync now enabled globally (all domains) so downloads are visible everywhere
  const isDMPage = isTopFrame;
  if (isDMPage) {
    console.log("📥 [DM Content] Requesting current download status to sync download manager across tabs");
    
    // Add a small delay to ensure background script is ready
    setTimeout(() => {
      chrome.runtime.sendMessage({
        action: "getQueueStatus"
      }, (response) => {
        if (response && response.activeDownloads && response.activeDownloads.length > 0) {
          console.log(`📊 [DM Content] Found ${response.activeDownloads.length} active downloads to sync`);
          
          // Ensure download manager is initialized before syncing downloads
          setupCompatibilityLayer().then(() => {
            response.activeDownloads.forEach(async (download) => {
              if (showDownloadProgress) {
                await showDownloadProgress(
                  download.id,
                  download.title || "Active Download",
                  0, // downloaded bytes (not applicable)
                  0, // total bytes (not applicable) 
                  download.percentage,
                  download.status
                );
              }
            });
          }).catch(error => {
            console.error("❌ Failed to initialize download manager for cross-tab sync:", error);
          });
        } else {
          console.log("📊 [DM Content] No active downloads found or response structure issue");
        }
      });
    }, 2000);

    // Keep panel in sync when tab becomes visible again (e.g., after tab switch)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
      try {
        sendRuntimeMessageSafely({ action: 'getQueueStatus' }, (response) => {
            if (!response || !response.success) return;
            setupCompatibilityLayer().then(async () => {
              // Diff-based sync to remove stale items and update/add current ones
              try {
                const mgr = window.globalDownloadManager;
                if (mgr) {
                  const current = mgr.getAllDownloads();
                  const currentIds = new Set(Array.from(current.keys()));
                  const live = Array.isArray(response.activeDownloads) ? response.activeDownloads : [];
                  const liveIds = new Set(live.map(d => d.id));

                  // Remove stale items not present anymore
                  for (const id of currentIds) {
                    if (!liveIds.has(id)) {
                      mgr.removeDownloadItem(id);
                    }
                  }

                  // Upsert all live items
                  if (showDownloadProgress) {
                    for (const d of live) {
                      await showDownloadProgress(
                        d.id,
                        d.title || 'Active Download',
                        0,
                        0,
                        d.percentage,
                        d.status
                      );
                    }
                  }
                }
              } catch (e) {}
            }).catch(() => {});
          });
        } catch (_) {}
      }
    });

    // Optional: react to background state changes via storage to keep cross-tab UI fresh
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        // Avoid duplicating updates: the download manager state already listens to storage changes
        // Enable this push bridge only if explicitly requested
        if (typeof window !== 'undefined' && window.__dm_enable_storage_push === true) {
          if (area !== 'local' || !changes.downloadManagerGlobalState) return;
          const newState = changes.downloadManagerGlobalState.newValue;
          if (!newState || !newState.downloads) return;
          setupCompatibilityLayer().then(async () => {
            if (!showDownloadProgress) return;
            for (const id of Object.keys(newState.downloads)) {
              const d = newState.downloads[id];
              await showDownloadProgress(
                d.id || id,
                d.filename || 'Download',
                d.downloaded || 0,
                d.total || 0,
                d.progress || 0,
                d.status || ''
              );
            }
          }).catch(() => {});
        }
      });
    } catch (_) {}
  }

  console.log("✅ Content script loaded successfully with modular detectors");

} // End of main execution block

// Lightweight bridge: allow background to trigger content-script Skool download as fallback
try {
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (!request || !request.action) return;
    if (request.action === 'startSkoolContentDownload') {
      (async () => {
        try {
          await downloadSkoolVideoFromContentScript(request.m3u8Url, request.fileName);
          sendResponse({ success: true });
        } catch (e) {
          sendResponse({ success: false, error: e?.message || String(e) });
        }
      })();
      return true;
    }
  });
} catch (_) {}

}
