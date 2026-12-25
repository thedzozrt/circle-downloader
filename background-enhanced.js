// =================================================================================

function stableDownloadKeyValue(value) {
  if (value == null) return '';
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value).trim();
  }
  return '';
}

function hashDownloadAssetKey(input) {
  const text = String(input || 'download');
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function collectDownloadAssetParts(value, parts = []) {
  if (!value || parts.length >= 8) return parts;
  if (typeof value === 'string') {
    parts.push(value);
    return parts;
  }
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 4)) collectDownloadAssetParts(item, parts);
    return parts;
  }
  if (typeof value !== 'object') return parts;
  const keys = [
    'assetKey', 'videoId', 'id', 'postId', 'mediaId', 'itemId',
    'url', 'downloadUrl', 'videoUrl', 'src', 'permalink', 'pageUrl', 'title', 'filename', 'fileName',
  ];
  for (const key of keys) {
    const part = stableDownloadKeyValue(value[key]);
    if (part) parts.push(part);
    if (parts.length >= 8) return parts;
  }
  for (const key of ['asset', 'videoInfo', 'embedInfo', 'selectedFormat', 'format', 'playlistVideo']) {
    if (value[key]) collectDownloadAssetParts(value[key], parts);
    if (parts.length >= 8) return parts;
  }
  return parts;
}

// A stable asset key prevents duplicate concurrent downloads of the same video.
function buildDownloadAssetKey(...sources) {
  const parts = [];
  for (const source of sources) collectDownloadAssetParts(source, parts);
  const rawKey = parts.filter(Boolean).join('|').slice(0, 1000) || ('download|' + Date.now());
  return 'asset:' + hashDownloadAssetKey(rawKey);
}
// MAIN BACKGROUND SCRIPT - REFACTORED
// =================================================================================

import './site-config.js';
import './logger.js';
const logger = globalThis.sLogger;
try {
  const map = { none: 'silent', error: 'error', warn: 'warn', log: 'info', info: 'info', debug: 'debug' };
  const sc = globalThis.SiteConfig || {};
  const lvl = map[String(sc.LOG_LEVEL || '').toLowerCase()] || undefined;
  if (lvl) logger.setLevel(lvl);
} catch (_) {}
import { set, get, remove } from "./indexed-db.js";
import { LoomHandler } from "./handlers/loom-handler.js";
import { SkoolHandler } from "./handlers/skool-handler.js";
import { VimeoHandler } from "./handlers/vimeo-handler.js";
import { WistiaHandler } from "./handlers/wistia-handler.js";
import { YouTubeHandler } from "./handlers/youtube-handler.js";
import { CircleHandler } from "./handlers/circle-handler.js";
import { TellaHandler } from "./handlers/tella-handler.js";
import { DownloadTaskRegistry, ACTIVE_DOWNLOAD_ERROR, MISSING_ASSET_KEY_ERROR } from "./download-manager/download-task-registry.js";

const LEGACY_ACCESS_STORAGE_KEYS = [
  'isActivated',
  'circle-downloader:token',
  'circle-downloader:entitlements',
  'circle-downloader:expiresAt',
  'circle-downloader:sessionToken',
  'circle-downloader:deviceId',
  'circle-downloader:lastCheck',
  'circle-downloader:email',
  'circle-downloader:funnelThrottle',
  'circle-downloader:accessDiagnostics',
  'circle-downloader:paywallOpenedAt',
  'telemetry:auth:circle-downloader',
  'otpState:circle-downloader',
  'authEmail',
  'otpState:default-entitlement',
  'serpTrialHolds:v1',
];

try {
  chrome.runtime.onInstalled.addListener(() => {
    chrome.storage.local.remove(LEGACY_ACCESS_STORAGE_KEYS, () => {
      if (chrome.runtime.lastError) {
        console.warn('Could not clear legacy account/trial data:', chrome.runtime.lastError.message);
      }
    });
  });
} catch (_) {}

logger.info(" Universal Video Downloader Background Script Starting...");

// =================================================================================
// GLOBAL STATE & CONFIGURATION
// =================================================================================

// Blocked domains guard: prevent any runtime behavior on Skool or Kajabi
const BLOCKED_HOST_PATTERNS = [
  /(^|\.)skool\.com$/i,
  /(^|\.)video\.skool\.com$/i,
  /^kajabi\.com$/i,
  /(^|\.)kajabi\.com$/i,
];

function isBlockedUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:') return false;
    return BLOCKED_HOST_PATTERNS.some((rx) => rx.test(u.hostname));
  } catch (_) {
    return false;
  }
}

let offscreenCreated = false;
let offscreenProcessingQueue = []; // Queue for processing tasks
let offscreenBusy = false; // Track if offscreen is currently processing
let offscreenIdleTimer = null; // Idle timer for offscreen teardown

const OFFSCREEN_IDLE_TIMEOUT_MS = 25000; // Keep document alive just under SW idle window

// Enhanced download tracking. There is no extension-imposed cap on simultaneous video downloads.
const maxConcurrentDownloads = null; // null means unlimited; browser/platform limits may still apply.
const downloadTaskRegistry = new DownloadTaskRegistry({ maxConcurrent: maxConcurrentDownloads });

// On startup, proactively prune stale entries from chrome.storage to avoid ghost downloads
async function pruneGlobalDownloadStateNow() {
  try {
    const state = await getPersistedDownloadState();
    const prunedDownloads = pruneDownloadEntries(state.downloads);
    const changed = Object.keys(prunedDownloads).length !== Object.keys(state.downloads || {}).length;
    if (changed) {
      await persistDownloadState({
        ...state,
        downloads: prunedDownloads
      });
      logger.info(` Pruned stale download entries from storage (kept ${Object.keys(prunedDownloads).length})`);
    }
  } catch (e) {
    logger.warn(' Failed to prune global download state on startup:', e?.message || e);
  }
}

// Run the pruning shortly after service worker starts
setTimeout(() => { pruneGlobalDownloadStateNow(); }, 500);

// Enhanced progress tracking for multiple downloads
let currentDownloadProgress = {
  percentage: 0,
  status: "",
  speed: "",
  activeDownloads: [],
  queueInfo: { queued: 0, downloading: 0, cancelled: 0, total: 0, maxConcurrent: maxConcurrentDownloads }
};
// Throttle state writes to storage to prevent event storms across tabs
const __dm_lastStorageSync = new Map(); // downloadId -> { t: timestamp, p: percentage, s: status }

const DOWNLOAD_STATE_KEY = 'downloadManagerGlobalState';
let downloadStateCache = null; // Cached copy of persisted state
const DEFAULT_LINGER_MS = 2000; // default linger for successful completions
let downloadStateMutationQueue = Promise.resolve();
const terminalDownloadLocks = new Map(); // downloadId -> { at, reason }

function queueDownloadStateMutation(task) {
  downloadStateMutationQueue = downloadStateMutationQueue
    .then(() => task())
    .catch((error) => {
      console.error('Download state mutation failed:', error);
    });
  return downloadStateMutationQueue;
}

function setTerminalDownloadLock(downloadId, reason = 'terminal') {
  if (!downloadId) return;
  terminalDownloadLocks.set(downloadId, { at: Date.now(), reason });
}

function clearTerminalDownloadLock(downloadId) {
  if (!downloadId) return;
  terminalDownloadLocks.delete(downloadId);
}

function isTerminalDownloadLocked(downloadId) {
  return !!terminalDownloadLocks.get(downloadId);
}

function deepClone(value) {
  if (value === undefined || value === null) {
    return value;
  }
  try {
    if (typeof structuredClone === 'function') {
      return structuredClone(value);
    }
  } catch (_) {
    // Ignore and fallback to JSON copy
  }
  return JSON.parse(JSON.stringify(value));
}

function sanitizeDownloadState(raw) {
  const base = (raw && typeof raw === 'object') ? raw : {};
  const downloads = {};
  if (base.downloads && typeof base.downloads === 'object') {
    for (const [id, info] of Object.entries(base.downloads)) {
      if (info && typeof info === 'object') {
        downloads[id] = { ...info };
      }
    }
  }

  return {
    downloads,
    isCollapsed: !!base.isCollapsed,
    lastUpdate: typeof base.lastUpdate === 'number' ? base.lastUpdate : Date.now()
  };
}

async function getPersistedDownloadState() {
  if (!downloadStateCache) {
    const result = await chrome.storage.local.get([DOWNLOAD_STATE_KEY]);
    downloadStateCache = sanitizeDownloadState(result[DOWNLOAD_STATE_KEY]);
  }
  return deepClone(downloadStateCache);
}

async function persistDownloadState(nextState) {
  // Preserve latest collapsed preference from storage to avoid clobbering
  // user actions from content scripts.
  try {
    const current = await chrome.storage.local.get([DOWNLOAD_STATE_KEY]);
    const prev = sanitizeDownloadState(current[DOWNLOAD_STATE_KEY]);
    const merged = {
      downloads: nextState && nextState.downloads ? nextState.downloads : prev.downloads,
      // Always carry forward the stored collapsed state unless explicitly changed
      isCollapsed: prev.isCollapsed,
      lastUpdate: Date.now()
    };
    downloadStateCache = merged;
    await chrome.storage.local.set({ [DOWNLOAD_STATE_KEY]: merged });
    return deepClone(merged);
  } catch (e) {
    // Fallback to prior behavior if anything goes wrong
    const sanitized = sanitizeDownloadState({ ...nextState, lastUpdate: Date.now() });
    downloadStateCache = sanitized;
    await chrome.storage.local.set({ [DOWNLOAD_STATE_KEY]: sanitized });
    return deepClone(sanitized);
  }
}

function isStaleDownloadEntry(info) {
  if (!info || typeof info !== 'object') return true;
  const status = String(info.status || '').toLowerCase();
  // Respect a linger window for terminal states
  if (typeof info.lingerUntil === 'number' && Date.now() < info.lingerUntil) {
    return false;
  }
  return (
    info.isCompleted === true ||
    info.isCancelled === true ||
    (info.progress >= 100) ||
    status.includes('cancelled') ||
    status.includes('canceled') ||
    status.includes('failed') ||
    status.includes('error') ||
    status.includes('interrupted')
  );
}

function looksExplicitCancelOrFail(statusLower) {
  const s = String(statusLower || '').toLowerCase();
  return (
    s.includes('cancelled') ||
    s.includes('canceled') ||
    s.includes('failed') ||
    s.includes('error') ||
    s.includes('interrupted')
  );
}

function pruneDownloadEntries(downloads, retainIds = new Set()) {
  const pruned = {};
  for (const [id, info] of Object.entries(downloads || {})) {
    if (retainIds.has(id) || !isStaleDownloadEntry(info)) {
      pruned[id] = info;
    }
  }
  return pruned;
}

// =================================================================================
// CORE UTILITIES
// =================================================================================

/**
 * Creates the offscreen document for media processing (FastStream) if it doesn't already exist.
 * This function should only be called from within the processing queue.
 */
function resetOffscreenIdleTimer() {
  if (offscreenIdleTimer) {
    clearTimeout(offscreenIdleTimer);
    offscreenIdleTimer = null;
  }
}

function scheduleOffscreenIdleClose() {
  resetOffscreenIdleTimer();
  offscreenIdleTimer = setTimeout(() => {
    offscreenIdleTimer = null;
    closeOffscreenDocument();
  }, OFFSCREEN_IDLE_TIMEOUT_MS);
}

async function createOffscreenDocument() {
  // If already created, just return
  if (offscreenCreated) {
    logger.info(" Offscreen document already exists");
    return;
  }
  
  logger.info(" Creating offscreen document...");

  await new Promise(async (resolve, reject) => {
    const timeout = setTimeout(() => {
      chrome.runtime.onMessage.removeListener(listener);
      reject(
        new Error("Offscreen document creation timed out after 30 seconds.")
      );
    }, 30000);

    const listener = (message) => {
      if (message.type === "FASTSTREAM_OFFSCREEN_READY") {
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        offscreenCreated = true;
        logger.info(" Offscreen document is ready.");
        resolve();
      } else if (message.type === "OFFSCREEN_ERROR") {
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        logger.error(" Offscreen document failed to load:", message.error);
        reject(new Error(`Offscreen document error: ${message.error.message}`));
      }
    };

    chrome.runtime.onMessage.addListener(listener);

    try {
      await chrome.offscreen.createDocument({
        url: "offscreen-faststream.html",
        reasons: ["WORKERS"],
        justification:
          "FastStream HLS2MP4 converter needs to run in a separate worker process.",
      });
      console.log(" New offscreen document created, waiting for ready signal...");
    } catch (error) {
      if (error.message && error.message.includes('Only a single offscreen')) {
        console.log(" Offscreen document already exists - reusing existing instance");
        offscreenCreated = true;
        clearTimeout(timeout);
        chrome.runtime.onMessage.removeListener(listener);
        resolve();
        return;
      }
      clearTimeout(timeout);
      chrome.runtime.onMessage.removeListener(listener);
      console.error(" Failed to create offscreen document:", error);
      reject(error);
    }
  });
}

/**
 * Closes the offscreen document if it exists and no processing is queued.
 */
async function closeOffscreenDocument() {
  resetOffscreenIdleTimer();
  // Don't close if there are queued processing tasks
  if (offscreenProcessingQueue.length > 0 || offscreenBusy) {
    console.log(" Offscreen document has queued processing, not closing");
    return;
  }
  
  if (!offscreenCreated) return;

  try {
    await chrome.offscreen.closeDocument();
    offscreenCreated = false;
    console.log(" Offscreen document closed");
  } catch (error) {
    console.warn(" Error closing offscreen document:", error);
  }
}

/**
 * Queues a processing task to run in the offscreen document
 * Downloads can happen concurrently, but processing is sequential
 */
async function queueOffscreenProcessing(processingTask) {
  return new Promise((resolve, reject) => {
    const taskWrapper = {
      task: processingTask,
      resolve,
      reject,
      timestamp: Date.now()
    };

    resetOffscreenIdleTimer();
    offscreenProcessingQueue.push(taskWrapper);
    console.log(` Queued processing task (queue length: ${offscreenProcessingQueue.length})`);
    
    // Start processing if not busy
    if (!offscreenBusy) {
      processOffscreenQueue();
    }
  });
}

/**
 * Processes the next item in the offscreen processing queue
 */
async function processOffscreenQueue() {
  if (offscreenBusy || offscreenProcessingQueue.length === 0) {
    return;
  }
  
  offscreenBusy = true;
  const taskWrapper = offscreenProcessingQueue.shift();
  
  console.log(` Starting offscreen processing (${offscreenProcessingQueue.length} remaining)`);
  
  try {
    // Ensure offscreen document exists
    await createOffscreenDocument();
    
    // Execute the processing task
    const result = await taskWrapper.task();
    
    console.log(` Offscreen processing completed`);
    taskWrapper.resolve(result);
    
  } catch (error) {
    console.error(` Offscreen processing failed:`, error);
    taskWrapper.reject(error);
  } finally {
    offscreenBusy = false;
    
    // Process next item in queue
    if (offscreenProcessingQueue.length > 0) {
      console.log(` Processing next queued task`);
      Promise.resolve().then(() => processOffscreenQueue());
    } else {
      console.log(` Processing queue empty, scheduling offscreen teardown`);
      scheduleOffscreenIdleClose();
    }
  }
}

/**
 * Updates the global download state in chrome.storage for cross-tab synchronization
 */
function isTerminalUpdate(snapshot = {}) {
  return isStaleDownloadEntry(snapshot);
}

async function updateGlobalDownloadState(downloadId, updates) {
  return queueDownloadStateMutation(async () => {
    try {
      const state = await getPersistedDownloadState();
      const downloads = pruneDownloadEntries(state.downloads);

      // Get download info from registry for filename fallback
      const entry = downloadTaskRegistry.get(downloadId);
      const downloadInfo = entry ? entry.videoInfo : null;

      const existing = downloads[downloadId] || {};
      const candidate = {
        id: downloadId,
        filename: existing.filename || downloadInfo?.title || 'Unknown',
        progress: 0,
        status: 'Starting...',
        startTime: existing.startTime || Date.now(),
        isCompleted: false,
        isCancelled: false,
        downloaded: 0,
        total: 0,
        speed: '',
        ...existing,
        ...updates,
        lastUpdate: Date.now()
      };

      // Normalize linger settings (allow callers to pass lingerMs)
      if (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0) {
        candidate.lingerUntil = Date.now() + updates.lingerMs;
      }

      const terminalUpdate = isTerminalUpdate(candidate);
      if (!terminalUpdate && isTerminalDownloadLocked(downloadId)) {
        // Ignore late in-flight progress updates after terminal state.
        return;
      }

      if (terminalUpdate) {
        // For explicit cancel/failure, remove immediately from storage
        if (looksExplicitCancelOrFail(candidate.status)) {
          setTerminalDownloadLock(downloadId, 'cancel-or-fail');
          delete downloads[downloadId];
          await persistDownloadState({ ...state, downloads });
          return;
        }

        // Otherwise, treat as successful completion and linger
        const lingerMs = (typeof updates?.lingerMs === 'number' && updates.lingerMs > 0)
          ? updates.lingerMs
          : DEFAULT_LINGER_MS;
        candidate.isCompleted = true;
        candidate.lingerUntil = Date.now() + lingerMs;
        setTerminalDownloadLock(downloadId, 'completed');
        downloads[downloadId] = candidate;
        await persistDownloadState({ ...state, downloads });
        return;
      }

      downloads[downloadId] = candidate;

      await persistDownloadState({
        ...state,
        downloads
      });

    } catch (error) {
      console.error('Failed to update global download state:', error);
    }
  });
}

/**
 * Removes a download from global state
 */
async function removeFromGlobalDownloadState(downloadId) {
  return queueDownloadStateMutation(async () => {
    try {
      const state = await getPersistedDownloadState();
      const downloads = pruneDownloadEntries(state.downloads);
      const hadEntry = !!downloads[downloadId];
      if (hadEntry) {
        delete downloads[downloadId];
      }
      await persistDownloadState({
        ...state,
        downloads
      });
      clearTerminalDownloadLock(downloadId);
      if (hadEntry) {
        console.log(` Removed from global state: ${downloadId}`);
      } else {
        console.log(` Global state already clear for: ${downloadId} (forced sync)`);
      }
      
    } catch (error) {
      console.error('Failed to remove from global download state:', error);
    }
  });
}

/**
 * Sends a progress update message to the popup and content script side panel.
 */
function sendProgressToPopup(percentage, status, speed = "", downloadId = null) {
  if (downloadId) {
    console.log(` [Progress] ${downloadId}: ${percentage}% - ${status} (${speed})`);
    downloadTaskRegistry.updateProgress(downloadId, {
      percentage,
      status,
      speed,
    });

    // Throttle updates to storage: write if >400ms since last or >=1% change or status changed
    try {
      const now = Date.now();
      const last = __dm_lastStorageSync.get(downloadId) || { t: 0, p: -1, s: '' };
      const timeOk = (now - last.t) >= 400;
      const progressOk = Math.abs((percentage || 0) - (last.p || 0)) >= 1;
      const statusOk = (status || '') !== (last.s || '');
      if (timeOk || progressOk || statusOk) {
        updateGlobalDownloadState(downloadId, {
          progress: percentage,
          status,
          speed,
          downloaded: 0, // TODO: add downloaded bytes when available
          total: 0,
        });
        __dm_lastStorageSync.set(downloadId, { t: now, p: percentage, s: status });
      }
    } catch (e) {
      // Best-effort; ignore throttling errors
    }
  } else {
    console.warn(` [Progress] No downloadId provided: ${percentage}% - ${status}`);
  }

  const queueStatus = getQueueStatus();
  const activeProgresses = downloadTaskRegistry.getProgressSnapshot();
  const avgPercentage = activeProgresses.length > 0
    ? activeProgresses.reduce((sum, item) => sum + (item.percentage || 0), 0) / activeProgresses.length
    : (typeof percentage === 'number' ? percentage : 0);

  const aggregatedStatus = queueStatus.downloading > 1 && status
    ? `${status} (${queueStatus.downloading} active, ${queueStatus.queued} queued)`
    : status;

  currentDownloadProgress = {
    percentage: avgPercentage,
    status: aggregatedStatus,
    speed,
    activeDownloads: activeProgresses,
    queueInfo: queueStatus,
  };

  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_PROGRESS",
        percentage: avgPercentage,
        status: aggregatedStatus,
        speed,
        activeDownloads: activeProgresses,
        queueInfo: queueStatus,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }

  if (downloadId) {
    const entry = downloadTaskRegistry.get(downloadId);
    if (entry) {
      sendProgressToContentScript(
        downloadId,
        entry.videoInfo?.title || "Unknown Video",
        0,
        0,
        entry.progress?.percentage ?? percentage,
        entry.progress?.status ?? status
      );
    }
  }
}

/**
 * Sends progress update to content script side panel
 */
async function sendCancelToContentScript(downloadId) {
  try {
    const tabs = await chrome.tabs.query({});
    let sent = 0;
    for (const tab of tabs) {
      if (!tab.url || !/^https?:/i.test(tab.url)) continue;
      try {
        await chrome.tabs.get(tab.id);
        // Intentionally omit frameId so the cancel request can reach whichever
        // frame owns the active download (top frame or iframe).
        await chrome.tabs.sendMessage(tab.id, { action: 'cancelDownload', downloadId });
        sent++;
      } catch (_) { /* ignore per-tab errors */ }
    }
    if (sent === 0) {
      console.warn(' No tabs received cancelDownload message');
    }
    return sent > 0;
  } catch (error) {
    console.error(' Failed to broadcast cancel message:', error);
    return false;
  }
}

async function sendProgressToContentScript(downloadId, filename, downloaded, total, progress, status) {
  try {
    // Broadcast to ALL tabs (global DM). We'll query without URL filter for maximum coverage.
    // Later we could optimize by tracking tabs where content script was confirmed.
    const allTabs = await chrome.tabs.query({});

    let successCount = 0;
    for (const tab of allTabs) {
      // Skip non-http(s) schemes
      if (!tab.url || !/^https?:/i.test(tab.url)) continue;
      try {
        await chrome.tabs.get(tab.id);
        await chrome.tabs.sendMessage(
          tab.id,
          {
            action: 'showDownloadProgress',
            downloadId,
            filename,
            downloaded,
            total,
            progress,
            status
          },
          { frameId: 0 }
        );
        successCount++;
      } catch (error) {
        if (!error?.message?.includes('Could not establish connection') &&
            !error?.message?.includes('Receiving end does not exist')) {
          console.log(` Progress update failed for tab ${tab.id}:`, error.message);
        }
      }
    }

    if (successCount === 0) {
      console.log(' Progress update: No tabs accepted the message (panel may be hidden or script not injected yet)');
    }
  } catch (error) {
    console.error(' Error in sendProgressToContentScript:', error);
  }
}

/**
 * Gets the current video title for a download ID
 */
function getCurrentVideoTitle(downloadId) {
  const entry = downloadTaskRegistry.get(downloadId);
  return entry?.videoInfo?.title || null;
}

/**
 * Sends a download completion message to the popup.
 */
function sendDownloadComplete(status = "Download completed!") {
  currentDownloadProgress = { percentage: 100, status, speed: "" };
  
  console.log(` [Background] Sending download completion: ${status}`);
  
  try {
    // Send to popup
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_COMPLETE",
        status,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

// =================================================================================
// CONCURRENT DOWNLOAD MANAGEMENT
// =================================================================================

/**
 * Generates a unique download ID
 */
function generateDownloadId() {
  return downloadTaskRegistry.generateId();
}

/**
 * Adds a video to the download queue
 */
function queueDownload(videoInfo, handler, handlerMethod = 'downloadVideo', downloadIdAwareUtils = null, downloadId = null, reservation = null) {
  const entry = downloadTaskRegistry.registerDownload({
    id: downloadId,
    videoInfo,
    handler,
    handlerMethod,
    utils: downloadIdAwareUtils,
    reservation,
  });

  console.log(` Queued download: "${videoInfo.title}" (ID: ${entry.id})`);

  sendProgressToPopup(0, `Queued: ${videoInfo.title}`, "", entry.id);

  processDownloadQueue();

  return entry.id;
}

/**
 * Processes the download queue - starts every queued video download immediately.
 * There is no extension-imposed maximum number of active video files.
 */
async function processDownloadQueue() {
  const activeCount = downloadTaskRegistry.getActiveCount();
  const queuedItems = downloadTaskRegistry.getQueuedEntries();

  console.log(` Queue status: ${activeCount} active, ${queuedItems.length} queued (concurrency: unlimited)`);

  for (const item of queuedItems) {
    startQueuedDownload(item);
  }
}

/**
 * Starts a specific queued download
 */
async function startQueuedDownload(entry) {
  if (!entry) return;

  const { id, videoInfo, handler, handlerMethod, utils } = entry;

  console.log(` Starting download: "${videoInfo.title}" (ID: ${id})`);

  const abortController = new AbortController();
  const activeEntry = downloadTaskRegistry.markActive(id, { abortController });

  sendProgressToPopup(0, `Starting: ${videoInfo.title}`, "", id);

  const downloadPromise = (async () => {
    const originalUtils = handler.utils;

    try {
      // Download admission and duplicate-asset protection are handled before queueing.
      if (utils) {
        console.log(` Restoring downloadIdAwareUtils for handler (ID: ${id})`);
        handler.utils = utils;
      } else {
        console.warn(` No stored utils found for download ${id}, using original utils`);
      }

      await handler[handlerMethod](videoInfo, abortController.signal);
      console.log(` Download completed: "${videoInfo.title}" (ID: ${id})`);
      return { success: true, id, title: videoInfo.title };
    } catch (error) {
      console.error(` Download failed: "${videoInfo.title}" (ID: ${id}):`, error);
      return { success: false, id, title: videoInfo.title, error: error.message, errorCode: error?.errorCode || globalThis.SerpFailureCode?.classifyDownloadFailure?.(error) || undefined };
    } finally {
      handler.utils = originalUtils;
      console.log(` Restored original utils for handler after completion (ID: ${id})`);
    }
  })();

  if (activeEntry) {
    activeEntry.promise = downloadPromise;
  }

  downloadPromise
    .then((result) => {
      handleDownloadCompletion(id, result);
    })
    .catch((error) => {
      console.error(` Unhandled error in download ${id}:`, error);
      handleDownloadCompletion(id, {
        success: false,
        id,
        title: videoInfo.title,
        error: error?.message || String(error),
      });
    });
}

/**
 * Handles download completion and cleanup
 */
function handleDownloadCompletion(downloadId, result) {
  const entry = downloadTaskRegistry.get(downloadId);
  const title = result.title || entry?.videoInfo?.title || 'Unknown download';

  console.log(` Cleaning up download: "${title}" (ID: ${downloadId})`);

  const wasCancelled = !!entry?.cancelled || entry?.status === 'cancelled';

  // Linger window for completed items (ms)
  const LINGER_MS = 2000;

  if (result.success) {
    downloadTaskRegistry.markCompleted(downloadId);
    // First, persist a lingered completed state so followers don't instantly remove
    try { updateGlobalDownloadState(downloadId, { progress: 100, status: `Completed: ${title}`, isCompleted: true, lingerMs: LINGER_MS }); } catch (_) {}
    // Then, notify UIs
    sendProgressToPopup(100, `Completed: ${title}`, "", downloadId);
  } else if (wasCancelled || (result.error && result.error.includes && result.error.includes('cancelled'))) {
    console.log(` Download was cancelled (${downloadId}), suppressing failure toast`);
    downloadTaskRegistry.markCancelled(downloadId, result.error || 'cancelled');
    sendProgressToPopup(0, `Cancelled: ${title}`, "", downloadId);
  } else {
    downloadTaskRegistry.markFailed(downloadId, result.error || 'Unknown error');
    sendProgressToPopup(0, `Failed: ${title}`, "", downloadId);
  }

  downloadTaskRegistry.remove(downloadId);
  // Defer removal from global state to allow a brief linger in UI
  setTimeout(() => {
    try { removeFromGlobalDownloadState(downloadId); } catch (_) {}
  }, LINGER_MS);

  console.log(` Final cleanup completed for: "${title}" (ID: ${downloadId})`);

  processDownloadQueue();
}

/**
 * Cancels a specific download
 */
async function cancelDownload(downloadId) {
  const entry = downloadTaskRegistry.get(downloadId);

  if (!entry) {
    console.warn(` Download not found for cancellation: ${downloadId}`);
    const forwarded = await sendCancelToContentScript(downloadId);
    sendProgressToContentScript(downloadId, "Download cancelled", 0, 0, 0, "cancelled");
    sendProgressToPopup(0, "Download cancelled", "", downloadId);
    removeFromGlobalDownloadState(downloadId);
    return forwarded;
  }

  const { status, abortController } = entry;

  downloadTaskRegistry.markCancelled(downloadId, 'user');

  if (abortController) {
    try {
      abortController.abort();
      console.log(` Signalled cancellation for active download: ${downloadId}`);
    } catch (error) {
      console.warn(` Failed to abort controller for ${downloadId}:`, error?.message || error);
    }
  }

  if (status === 'queued') {
    downloadTaskRegistry.updateProgress(downloadId, { percentage: 0, status: 'Cancelled' });
    downloadTaskRegistry.remove(downloadId);
  }

  if (entry.chromeDownloadIds && entry.chromeDownloadIds.size > 0) {
    for (const chromeId of entry.chromeDownloadIds) {
      try {
        chrome.downloads.cancel(chromeId, () => {
          if (chrome.runtime.lastError) {
            console.warn(` Failed to cancel Chrome download ${chromeId}: ${chrome.runtime.lastError.message}`);
          } else {
            console.log(` Cancelled Chrome download ${chromeId} for ${downloadId}`);
          }
        });
      } catch (error) {
        console.warn(` Error cancelling Chrome download ${chromeId}:`, error?.message || error);
      }
      downloadTaskRegistry.detachChromeDownload(chromeId);
      rejectPendingChromeDownload(chromeId, new Error('cancelled by user'));
    }
  }

  await sendCancelToContentScript(downloadId);
  sendProgressToContentScript(downloadId, "Download cancelled", 0, 0, 0, "cancelled");
  sendProgressToPopup(0, "Download cancelled", "", downloadId);
  removeFromGlobalDownloadState(downloadId);

  processDownloadQueue();

  return true;
}

/**
 * Cancels all downloads
 */
async function cancelAllDownloads() {
  console.log(" Cancelling all downloads...");

  const ids = Array.from(downloadTaskRegistry.entries(), ([id]) => id);
  await Promise.all(ids.map((id) => cancelDownload(id)));

  console.log(" All downloads have been signalled to cancel.");
}

/**
 * Gets the current download queue status
 */
function getQueueStatus() {
  return downloadTaskRegistry.getQueueSnapshot();
}

/**
 * Sends a download error message to the popup.
 */
function sendDownloadError(error) {
  currentDownloadProgress = {
    percentage: 0,
    status: `Error: ${error}`,
    speed: "",
  };
  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_ERROR",
        error,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

/**
 * Sends a download cancellation message to the popup.
 */
function sendDownloadCancelled(message = "Download cancelled by user") {
  currentDownloadProgress = {
    percentage: 0,
    status: "Download cancelled",
    speed: "",
  };
  try {
    chrome.runtime
      .sendMessage({
        type: "DOWNLOAD_CANCELLED",
        message,
      })
      .catch(() => {
        // Ignore errors if popup is closed
      });
  } catch (e) {
    // Ignore errors if extension context is invalid
  }
}

/**
 * Generates a browser-compatible UUID v4.
 */
const uuidv4 = () => {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) {
    var r = (Math.random() * 16) | 0,
      v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
};


/**
 * Polls chrome.downloads for progress updates until the download completes or fails.
 */
const pendingChromeDownloads = new Map();

function registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal) {
  return new Promise((resolve, reject) => {
    if (!chromeDownloadId) {
      reject(new Error('Invalid chrome download id'));
      return;
    }

    const entry = {
      downloadId,
      abortSignal: null,
      abortListener: null,
      pollInterval: null,
    };

    const cleanup = () => {
      if (entry.abortSignal && entry.abortListener) {
        try {
          entry.abortSignal.removeEventListener('abort', entry.abortListener);
        } catch (_) {}
      }
      // Stop any polling interval
      if (entry.pollInterval) {
        try {
          clearInterval(entry.pollInterval);
        } catch (_) {}
        entry.pollInterval = null;
      }
      pendingChromeDownloads.delete(chromeDownloadId);
    };

    entry.resolve = (value) => {
      cleanup();
      resolve(value);
    };

    entry.reject = (error) => {
      cleanup();
      reject(error);
    };

    pendingChromeDownloads.set(chromeDownloadId, entry);

    // Fallback: actively poll chrome.downloads for progress so the UI
    // continues to receive fresh percentage updates even if onChanged
    // events are sparse or throttled by the browser.
    try {
      entry.pollInterval = setInterval(() => {
        try {
          chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
            if (!downloads || downloads.length === 0) return;
            const info = downloads[0];
            const totalBytes = info.totalBytes || 0;
            const received = info.bytesReceived || 0;
            const percentage = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
            let statusMessage = 'Downloading...';

            if (totalBytes > 0 && info.state === 'in_progress') {
              const mbReceived = (received / 1024 / 1024).toFixed(1);
              const mbTotal = (totalBytes / 1024 / 1024).toFixed(1);
              statusMessage = `Downloading... ${mbReceived}/${mbTotal} MB`;
            }

            if (info.state === 'in_progress') {
              sendProgressToPopup(percentage, statusMessage, '', downloadId);
            } else if (info.state === 'complete' || info.state === 'interrupted') {
              // Let the existing onChanged handler handle final resolution;
              // we just stop polling here.
              if (entry.pollInterval) {
                clearInterval(entry.pollInterval);
                entry.pollInterval = null;
              }
            }
          });
        } catch (_) {
          // Ignore polling errors; onChanged handler is still the primary path.
        }
      }, 1000);
    } catch (_) {
      // If polling cannot be started, rely solely on onChanged events.
    }

    if (abortSignal && typeof abortSignal.addEventListener === 'function') {
      entry.abortSignal = abortSignal;
      entry.abortListener = () => {
        try {
          chrome.downloads.cancel(chromeDownloadId, () => {});
        } catch (_) {}
        entry.reject(new Error('cancelled by user'));
      };
      try {
        abortSignal.addEventListener('abort', entry.abortListener, { once: true });
      } catch (_) {}
      if (abortSignal.aborted) {
        entry.abortListener();
      }
    }
  });
}

function resolvePendingChromeDownload(chromeDownloadId, value) {
  const pending = pendingChromeDownloads.get(chromeDownloadId);
  if (pending) {
    pending.resolve(value);
  }
}

function rejectPendingChromeDownload(chromeDownloadId, error) {
  const pending = pendingChromeDownloads.get(chromeDownloadId);
  if (pending) {
    pending.reject(error instanceof Error ? error : new Error(error || 'Download failed'));
  }
}

/**
 * Downloads a file directly using the chrome.downloads API, with a fetch/blob fallback.
 * IMPORTANT: Resolves only when the Chrome download actually completes to avoid UI flicker.
 */
async function downloadFile(url, fileName, downloadId = null, abortSignal = null) {
  console.log(` Starting direct download from: ${url}`);

  sendProgressToPopup(0, "Starting download...", "", downloadId);

  try {
    if (!abortSignal && downloadId) {
      abortSignal = downloadTaskRegistry.get(downloadId)?.abortController?.signal || null;
    }

    try {
      // Keep this in the low single digits so that when chrome.downloads
      // begins reporting real byte-based progress (which often starts very
      // small), the UI can transition smoothly from this phase update.
      sendProgressToPopup(4, "Initiating file download...", "", downloadId);

      const chromeDownloadId = await new Promise((resolve, reject) => {
        chrome.downloads.download(
          { url, filename: fileName, saveAs: true },
          (id) => {
            if (chrome.runtime.lastError || !id) {
              reject(new Error(chrome.runtime.lastError?.message || "Download failed to start."));
            } else {
              resolve(id);
            }
          }
        );
      });

      if (downloadId) {
        downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId);
      }

      console.log(` Direct download initiated for: ${fileName} (ID: ${chromeDownloadId})`);

      await registerChromeDownloadPromise(chromeDownloadId, downloadId, abortSignal);
      return { success: true, title: fileName };
    } catch (directDownloadError) {
      if (directDownloadError?.message === 'cancelled by user') {
        throw directDownloadError;
      }
      console.warn(" Direct download failed, trying blob approach:", directDownloadError);
    }

    sendProgressToPopup(0, "Fetching video file...", "", downloadId);
    const response = await fetch(url, { signal: abortSignal || undefined });
    if (!response.ok) {
      throw new Error(`Download failed: ${response.status} ${response.statusText}`);
    }

    sendProgressToPopup(25, "Reading video data...", "", downloadId);
    const blob = await response.blob();
    const blobSize = blob.size;
    sendProgressToPopup(50, `Processing ${(blobSize / 1024 / 1024).toFixed(1)} MB file...`, '', downloadId);
    sendProgressToPopup(75, "Converting file for download...", "", downloadId);

    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = (error) => reject(new Error("Failed to read blob: " + error));
      reader.readAsDataURL(blob);
    });

    sendProgressToPopup(90, "Initiating download...", "", downloadId);
    const chromeDownloadId2 = await new Promise((resolve, reject) => {
      chrome.downloads.download({ url: dataUrl, filename: fileName, saveAs: true }, (id) => {
        if (chrome.runtime.lastError || !id) {
          reject(new Error(chrome.runtime.lastError?.message || 'Failed to start download'));
        } else {
          resolve(id);
        }
      });
    });

    if (downloadId) {
      downloadTaskRegistry.attachChromeDownload(downloadId, chromeDownloadId2);
    }

    await registerChromeDownloadPromise(chromeDownloadId2, downloadId, abortSignal);
    return { success: true, title: fileName };

  } catch (error) {
    console.error(" Download failed:", error);
    sendDownloadError(`Download failed: ${error.message}`);
    throw error;
  }
}

/**
 * Sanitizes a string to be used as a valid filename.
 */
function sanitizeFileName(title) {
  if (!title) return "Untitled_Video";
  return title
    .replace(/[^a-z0-9\s\-_]/gi, "")
    .replace(/\s+/g, "_")
    .toLowerCase();
}

/**
 * Handles thumbnail proxy requests to bypass CORS restrictions.
 */
async function handleThumbnailProxy(request, sender, sendResponse) {
  try {
    console.log(" Fetching thumbnail via proxy:", request.url);

    const response = await fetch(request.url);
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const blob = await response.blob();
    const reader = new FileReader();

    reader.onload = () => {
      console.log(" Thumbnail successfully fetched via proxy");
      sendResponse({
        success: true,
        dataUrl: reader.result,
      });
    };

    reader.onerror = () => {
      console.error(" Failed to convert thumbnail blob to data URL");
      sendResponse({
        success: false,
        error: "Failed to convert image to data URL",
      });
    };

    reader.readAsDataURL(blob);
  } catch (error) {
    console.error(" Thumbnail proxy failed:", error);
    sendResponse({
      success: false,
      error: error.message,
    });
  }
}

// =================================================================================
// HANDLERS INITIALIZATION
// =================================================================================

/**
 * Safe wrapper for createOffscreenDocument that automatically queues
 * This ensures all offscreen usage goes through the processing queue
 */
async function safeCreateOffscreenDocument() {
  // If we're already in the processing queue, use direct creation
  if (offscreenBusy) {
    return await createOffscreenDocument();
  }
  
  // Otherwise, queue a minimal processing task just to ensure offscreen exists
  return await queueOffscreenProcessing(async () => {
    await createOffscreenDocument();
    console.log(" Offscreen document ensured via queue");
    return; // No processing needed, just ensure document exists
  });
}

const DETECTED_VIDEO_CACHE_MAX_AGE_MS = 2 * 60 * 1000;

function isFreshDetectedVideo(info) {
  if (!info || typeof info !== "object") return false;
  if (typeof info.timestamp !== "number") return false;
  return Date.now() - info.timestamp <= DETECTED_VIDEO_CACHE_MAX_AGE_MS;
}

function doesDetectedVideoMatchUrl(info, currentUrl) {
  if (!currentUrl || !info?.url) return true;
  try {
    const tabUrl = new URL(currentUrl);
    const infoUrl = new URL(info.url);
    return (
      tabUrl.hostname === infoUrl.hostname &&
      tabUrl.pathname === infoUrl.pathname
    );
  } catch (_) {
    return true;
  }
}

// Base utilities that can be safely shared (no state)
const baseUtils = {
  createOffscreenDocument: safeCreateOffscreenDocument,
  safeCreateOffscreenDocument: safeCreateOffscreenDocument,
  closeOffscreenDocument,
  queueOffscreenProcessing,
  sendProgressToPopup,
  sendDownloadComplete,
  sendDownloadError,
  sendDownloadCancelled,
  downloadFile,
  sanitizeFileName,
  uuidv4,
  set,
  get,
  remove,
  addActiveDownloadId: (chromeDownloadId, downloadId = null) => {
    if (!chromeDownloadId) return;
    const targetId = downloadId || null;
    if (!targetId) {
      return;
    }
    downloadTaskRegistry.attachChromeDownload(targetId, chromeDownloadId);
  },
  deleteActiveDownloadId: (chromeDownloadId) => {
    if (!chromeDownloadId) return;
    downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
  },
  clearActiveDownloadIds: () => {
    for (const chromeId of downloadTaskRegistry.getTrackedChromeDownloadIds()) {
      downloadTaskRegistry.detachChromeDownload(chromeId);
    }
  },
  updateDownloadTitle: async (downloadId, newTitle) => {
    try {
      if (!downloadId || !newTitle) return;
      const entry = downloadTaskRegistry.get(downloadId);
      if (entry && entry.videoInfo) {
        entry.videoInfo = { ...entry.videoInfo, title: newTitle };
        entry.filename = newTitle;
        if (entry.progress) {
          entry.progress.title = newTitle;
        }
      }
      await updateGlobalDownloadState(downloadId, { filename: newTitle });
    } catch (_) {}
  },
  getCachedDetectedVideo: async ({ tabId = null, currentUrl = "", platform = "" } = {}) => {
    try {
      const keys = ["detectedVideo"];
      const perTabKey =
        typeof tabId === "number" ? `detectedVideo:${tabId}` : null;
      if (perTabKey) keys.push(perTabKey);

      const cached = await chrome.storage.local.get(keys);
      const candidates = [];
      if (perTabKey && cached[perTabKey]) candidates.push(cached[perTabKey]);
      if (cached.detectedVideo) candidates.push(cached.detectedVideo);

      const platformNeedle = String(platform || "").toLowerCase();
      for (const candidate of candidates) {
        if (!isFreshDetectedVideo(candidate)) continue;
        if (
          platformNeedle &&
          String(candidate.platform || "").toLowerCase() !== platformNeedle
        ) {
          continue;
        }
        if (!doesDetectedVideoMatchUrl(candidate, currentUrl)) continue;
        return candidate;
      }
      return null;
    } catch (error) {
      console.warn("Failed to read cached detected video:", error);
      return null;
    }
  },
};

/**
 * Creates isolated utilities for a specific download
 * Each download gets its own state to prevent interference
 */
function createIsolatedUtils(downloadId) {
  // Individual download state (isolated from others)
  let downloadSpecificState = {
    offscreenCreated: false,
    activeDownloads: 1, // This download
    downloadCancelled: false,
    currentDownloadProgress: { percentage: 0, status: "", speed: "" }
  };

  return {
    ...baseUtils,
    currentDownloadId: downloadId, // Set the download ID
    addActiveDownloadId: (chromeDownloadId) => baseUtils.addActiveDownloadId(chromeDownloadId, downloadId),
    deleteActiveDownloadId: (chromeDownloadId) => baseUtils.deleteActiveDownloadId(chromeDownloadId),
    clearActiveDownloadIds: () => baseUtils.clearActiveDownloadIds(),
    // Ensure all progress updates are tagged with this download's ID, even if omitted by callers
    sendProgressToPopup: (percentage, status, speed = "", id = undefined) => {
      const effectiveId = (id !== undefined && id !== null) ? id : downloadId;
      return sendProgressToPopup(percentage, status, speed, effectiveId);
    },
    getGlobalState: () => ({
      ...downloadSpecificState,
      // Cancellation is now per-download
      downloadCancelled: downloadSpecificState.downloadCancelled,
      activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
      activeDownloadCount: downloadTaskRegistry.getActiveCount(),
      offscreenBusy, // Include processing status
      offscreenQueueLength: offscreenProcessingQueue.length,
    }),
    setGlobalState: (updates) => {
      // Update only this download's state
      if ("offscreenCreated" in updates)
        downloadSpecificState.offscreenCreated = updates.offscreenCreated;
      if ("activeDownloads" in updates) 
        downloadSpecificState.activeDownloads = updates.activeDownloads;
      if ("downloadCancelled" in updates) {
        downloadSpecificState.downloadCancelled = updates.downloadCancelled;
      }
      if ("currentDownloadProgress" in updates)
        downloadSpecificState.currentDownloadProgress = updates.currentDownloadProgress;
    },
    // Allow background to wire an AbortSignal to this utils instance
    attachAbortSignal: (signal) => {
      try {
        if (signal) {
          downloadSpecificState.downloadCancelled = signal.aborted || false;
          signal.addEventListener('abort', () => {
            downloadSpecificState.downloadCancelled = true;
          });
        }
      } catch (_) {}
    }
  };
}

/**
 * Creates fresh handler instances for each download with isolated state
 */
function createHandlerForDownload(platform, downloadId) {
  const isolatedUtils = createIsolatedUtils(downloadId);
  
  switch (platform.toLowerCase()) {
    case 'loom':
      return new LoomHandler(isolatedUtils);
    case 'skool':
      return new SkoolHandler(isolatedUtils);
    case 'vimeo':
      return new VimeoHandler(isolatedUtils);
    case 'wistia':
      return new WistiaHandler(isolatedUtils);
    case 'youtube':
      return new YouTubeHandler(isolatedUtils);
    case 'circle':
      return new CircleHandler(isolatedUtils);
    case 'tella':
      return new TellaHandler(isolatedUtils);
    case "SAVE_RAW_SEGMENTS_FASTSTREAM":
      // Offscreen document also receives this message and performs the save.
      break;
    default:
      throw new Error(`Unknown platform: ${platform}`);
  }
}

// Singleton handlers for non-download operations (findEmbed, extractInfo, etc.)
// These can be shared since they don't modify state
const sharedUtils = {
  ...baseUtils,
  getGlobalState: () => ({
    offscreenCreated,
    activeDownloads: downloadTaskRegistry.getActiveCount(),
    // Global cancellation removed; use per-download utils for cancellation state
    downloadCancelled: false,
    activeDownloadIds: downloadTaskRegistry.getTrackedChromeDownloadIds(),
    currentDownloadProgress,
    offscreenBusy,
    offscreenQueueLength: offscreenProcessingQueue.length,
  }),
  setGlobalState: (updates) => {
    if ("offscreenCreated" in updates)
      offscreenCreated = updates.offscreenCreated;
    if ("currentDownloadProgress" in updates)
      currentDownloadProgress = updates.currentDownloadProgress;
  },
};

const loomHandler = new LoomHandler(sharedUtils);
const skoolHandler = new SkoolHandler(sharedUtils);
const vimeoHandler = new VimeoHandler(sharedUtils);
const wistiaHandler = new WistiaHandler(sharedUtils);
const youtubeHandler = new YouTubeHandler(sharedUtils);
const circleHandler = new CircleHandler(sharedUtils);
const tellaHandler = new TellaHandler(sharedUtils);

const actionHandlers = {
  detectVideoOnCurrentTab: handleDetectVideo,
  extractVideoInfo: handleExtractVideoInfo,
  downloadVideo: handleDownloadVideo,
  getVideoInfo: (request, sender, sendResponse) => vimeoHandler.getVideoInfo(request, sender, sendResponse),
  clearCompletedDownloads: handleClearCompletedDownloads,
  findLoomEmbed: (request, sender, sendResponse) => loomHandler.findEmbed(request, sender, sendResponse),
  findVimeoEmbed: (request, sender, sendResponse) => vimeoHandler.findEmbed(request, sender, sendResponse),
  findYouTubeEmbed: (request, sender, sendResponse) => youtubeHandler.findEmbed(request, sender, sendResponse),
  findWistiaEmbed: (request, sender, sendResponse) => wistiaHandler.findEmbed(request, sender, sendResponse),
  findCircleVideo: (request, sender, sendResponse) => circleHandler.findEmbed(request, sender, sendResponse),
  findCircleNativeVideo: (request, sender, sendResponse) => circleHandler.findEmbed(request, sender, sendResponse),
  findTellaVideo: (request, sender, sendResponse) => tellaHandler.findEmbed(request, sender, sendResponse),
  extractCircleVideoInfo: (request, sender, sendResponse) => circleHandler.extractVideoInfo(request, sender, sendResponse),
  extractTellaVideoInfo: (request, sender, sendResponse) => tellaHandler.extractVideoInfo(request, sender, sendResponse),
  getAllCircleVideos: (request, sender, sendResponse) => circleHandler.getAllVideos(request, sender, sendResponse),
  getAllTellaVideos: (request, sender, sendResponse) => tellaHandler.getAllVideos(request, sender, sendResponse),
  findSkoolNativeVideo: (request, sender, sendResponse) => skoolHandler.findVideo(request, sender, sendResponse),
  getAllSkoolNativeVideos: (request, sender, sendResponse) => skoolHandler.getAllVideos(request, sender, sendResponse),
  cancelDownload: handleCancelDownload,
  cancelAllDownloads: async (request, sender, sendResponse) => {
    await cancelAllDownloads();
    sendResponse?.({ success: true, message: "All downloads cancelled" });
  },
  getQueueStatus: handleGetQueueStatus,
  cancelQueuedDownload: handleCancelQueuedDownload,
  checkDownloadStatus: handleCheckDownloadStatus,
  getAuthStatus: (request, sender, sendResponse) => vimeoHandler.getAuthStatus(request, sender, sendResponse),
  testOffscreen: handleTestOffscreen,
  storeSkoolSegment: (request, sender, sendResponse) => skoolHandler.storeSegment(request, sender, sendResponse),
  skoolDownloadProgress: (request, sender, sendResponse) => skoolHandler.handleProgress(request, sender, sendResponse),
  skoolDownloadReadyForProcessing: (request, sender, sendResponse) => skoolHandler.handleReadyForProcessing(request, sender, sendResponse),
  skoolDownloadFailed: (request, sender, sendResponse) => skoolHandler.handleDownloadFailed(request, sender, sendResponse),
  initStreamingDownload: (request, sender, sendResponse) => skoolHandler.initStreamingDownload(request, sender, sendResponse),
  streamSegmentBatch: (request, sender, sendResponse) => skoolHandler.streamSegmentBatch(request, sender, sendResponse),
  finalizeStreamingDownload: (request, sender, sendResponse) => skoolHandler.finalizeStreamingDownload(request, sender, sendResponse),
  abortStreamingDownload: (request, sender, sendResponse) => skoolHandler.abortStreamingDownload(request, sender, sendResponse),
  registerSkoolDownload: handleRegisterSkoolDownload,
  unregisterSkoolDownload: handleUnregisterSkoolDownload,
  loadThumbnailProxy: handleThumbnailProxy,
  saveDOM: handleSaveDOM,
};

async function invokeActionHandler(handler, request, sender, sendResponse) {
  if (typeof handler !== 'function') {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return;
  }

  try {
    const result = handler(request, sender, sendResponse);
    if (result && typeof result.then === 'function') {
      await result;
    }
  } catch (error) {
    console.error(` Error while handling action "${request.action}":`, error);
    if (sendResponse) {
      try {
        sendResponse({ success: false, error: error?.message || String(error) });
      } catch (_) {}
    }
  }
}

// =================================================================================
// MESSAGE ROUTER
// =================================================================================

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

  if (request?.type === "DOWNLOAD_BLOB_URL") {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return true;
  }
  // If the message comes from a blocked origin, reject early for any actionable requests
  try {
    const originUrl = sender?.url || sender?.tab?.url || sender?.origin || null;
    if (originUrl && isBlockedUrl(originUrl)) {
      // Allow only benign ping/debug messages through
      const benign = ["PONG", "DEBUG_MESSAGE", "OFFSCREEN_DOCUMENT_READY", "OFFSCREEN_ERROR", "FASTSTREAM_OFFSCREEN_READY"];
      if (!(request?.type && benign.includes(request.type))) {
        sendResponse?.({ success: false, error: "This extension is disabled on this site." });
        return false;
      }
    }
  } catch (_) {}

  // Fire-and-forget messages
  const fireAndForgetTypes = [
    "MERGE_AUDIO_VIDEO",
    "MERGE_SEGMENTS",
    "MERGE_SEGMENTS_RESPONSE",
    "OFFSCREEN_PROGRESS",
    "SAVE_RAW_SEGMENTS_FASTSTREAM",
    "MERGE_SEPARATE_AV",
    "MERGE_SEPARATE_AV_RESPONSE",
    "MERGE_RESPONSE",
    "MERGE_COMPLETE",
    "OFFSCREEN_DOCUMENT_READY",
    "OFFSCREEN_ERROR",
    "FASTSTREAM_OFFSCREEN_READY",
    "DEBUG_MESSAGE",
    "DOWNLOAD_PROCESSED_FILE",
    "DOWNLOAD_BLOB_URL",
    "DOWNLOAD_COMPLETE_NOTIFICATION",
    "PONG",
  ];

  const fireAndForgetActions = [
    "loomEmbedDetected",
    "videoDetected",
    "wistiaVideoDetected",
  ];

  if (
    fireAndForgetTypes.includes(request.type) ||
    fireAndForgetActions.includes(request.action)
  ) {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return false;
  }

  const handler = request.action ? actionHandlers[request.action] : null;

  if (handler) {
    // Block generic actions too if coming from a blocked tab
    if (sender?.tab?.url && isBlockedUrl(sender.tab.url)) {
      sendResponse?.({ success: false, error: "This extension is disabled on this site." });
      return true;
    }
    invokeActionHandler(handler, request, sender, sendResponse);
    return true;
  }

  if (request.action) {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return false;
  }

  if (request.type === "TELEMETRY_LOG") {
    handleFireAndForgetMessages(request, sender, sendResponse);
    return false;
  }

  console.log(
    " Handling message without action:",
    request.type || "unknown"
  );
  handleFireAndForgetMessages(request, sender, sendResponse);
  return false;
});

// =================================================================================
// CORE HANDLERS
// =================================================================================

async function handleDetectVideo(request, sender, sendResponse) {
  console.log(" Processing detectVideoOnCurrentTab request");
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });

    if (!tab || !tab.url) {
      if (sendResponse) {
        sendResponse({ success: false, error: "No active tab found." });
      }
      return;
    }

    let videoInfo = null;
    let parsedTabUrl = null;
    try {
      parsedTabUrl = new URL(tab.url);
    } catch (_) {}
    const pathname = parsedTabUrl?.pathname || "";
    const isLikelyCircleLessonRoute = /\/c\/[^/]+\/sections\/\d+\/lessons\/\d+/i.test(pathname);

    // Check for direct, official pages first
    if (tab.url.includes("loom.com/share/")) {
      videoInfo = await loomHandler.extractInfo(tab.url);
    } else if (tab.url.includes("vimeo.com/")) {
      videoInfo = await vimeoHandler.extractInfo(tab.url);
    } else if (
      tab.url.includes("wistia.com") ||
      tab.url.includes("wistia.net")
    ) {
      videoInfo = await wistiaHandler.extractInfo(tab.url);
    } else if (tab.url.includes("tella.tv")) {
      videoInfo = await tellaHandler.extractVideoInfo(tab.url);
    } else if (tab.url.includes("circle.so") || tab.url.includes("circle.com") || isLikelyCircleLessonRoute) {
      videoInfo = await circleHandler.extractVideoInfo(tab.url);
    }

    if (!videoInfo) {
      // Ask content script to check for embeds
      console.log("Asking content script to check for embeds...");
      const response = await chrome.tabs
        .sendMessage(tab.id, { action: "getVideoInfo" })
        .catch((err) => {
          console.warn(
            "Could not communicate with content script on this page.",
            err
          );
          return null;
        });

      if (response && response.success) {
        videoInfo = response.videoInfo;
      }
    }

    if (videoInfo) {
      if (sendResponse) {
        sendResponse({ success: true, videoInfo: videoInfo });
      }
    } else {
      if (sendResponse) {
        sendResponse({
          success: false,
          error: "No compatible video found on this page.",
        });
      }
    }
  } catch (error) {
    console.error("Error during video detection:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleExtractVideoInfo(request, sender, sendResponse) {
  console.log(" Processing extractVideoInfo request");

  // Route to appropriate handler based on URL
  if (request.url.includes("youtube.com") || request.url.includes("youtu.be")) {
    youtubeHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (
    request.url.includes("wistia.com") ||
    request.url.includes("wistia.net")
  ) {
    wistiaHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (request.url.includes("loom.com")) {
    loomHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (request.url.includes("tella.tv")) {
    tellaHandler.extractVideoInfo(request, sender, sendResponse);
  } else if (request.url.includes("circle.so") || request.url.includes("circle.com")) {
    circleHandler.extractVideoInfo(request, sender, sendResponse);
  } else {
    // Default to Vimeo for other URLs
    vimeoHandler.extractVideoInfo(request, sender, sendResponse);
  }
}

async function handleDownloadVideo(request, sender, sendResponse) {
  console.log(" Processing downloadVideo request with concurrent queue system");

  // Same-asset admission: reserve synchronously before any await so duplicate clicks cannot
  // queue the same video twice.
  const reservation = downloadTaskRegistry.reserveAssetKey(buildDownloadAssetKey(request));
  if (!reservation.ok) {
    sendResponse?.({ success: false, error: reservation.reason === 'active' ? ACTIVE_DOWNLOAD_ERROR : MISSING_ASSET_KEY_ERROR });
    return;
  }
  // Every exit before queueDownload returns releases the key. Once queued, the registry binds
  // it to that execution and only its own terminal cleanup releases it.
  const admission = { queued: false };
  try {
    return await admitReservedDownload(request, sender, sendResponse, reservation, admission);
  } finally {
    if (!admission.queued) {
      downloadTaskRegistry.releaseReservation(reservation);
    }
  }
}

async function admitReservedDownload(request, sender, sendResponse, reservation, admission) {
  // No global cancellation reset needed; per-download controllers handle cancellation.
  // The extension runs locally; no extension account or remote license check is required.

  // 🚨 FIX: Check for platform in videoInfo AND embedInfo - prioritize videoInfo
  // Accept either `videoInfo` or legacy `video` from callers (popup uses `video`)
  const videoInfo = request.videoInfo || request.video;
  const embedInfo = request.embedInfo;

  // Prefer platform provided by detectors (videoInfo/embedInfo) over URL hints.
  // URL can point to original source (e.g., Loom) while Skool serves natively.
  let platform = videoInfo?.platform || embedInfo?.platform || null;
  let platformInfo = videoInfo || embedInfo;

  if (platform) {
    console.log(" Detector-provided platform:", platform);
  } else if (request.url) {
    // Fallback to URL-based hint only when platform is unknown
    if (request.url.includes("loom.com")) {
      platform = "Loom";
      console.log(" URL-based platform hint: LOOM");
    } else if (request.url.includes("vimeo.com")) {
      platform = "Vimeo";
      console.log(" URL-based platform hint: VIMEO");
    } else if (
      request.url.includes("youtube.com") ||
      request.url.includes("youtu.be")
    ) {
      platform = "YouTube";
      console.log(" URL-based platform hint: YOUTUBE");
    } else if (request.url.includes("tella.tv")) {
      platform = "Tella";
      console.log(" URL-based platform hint: TELLA");
    } else if (request.url.includes("wistia.com")) {
      platform = "Wistia";
      console.log(" URL-based platform hint: WISTIA");
    }
  }

  // Some in-page overlay buttons still stamp Tella manifests as "Circle" or "Skool".
  // Normalize routing so these UI clicks reach the Tella handler.
  const tellaSourceCandidates = [
    request.url,
    videoInfo?.src,
    videoInfo?.m3u8Url,
    videoInfo?.manifestUrl,
    videoInfo?.url,
    embedInfo?.src,
    embedInfo?.m3u8Url,
    embedInfo?.manifestUrl,
    embedInfo?.url,
  ].filter((value) => typeof value === "string" && value.length > 0);
  const hasTellaSource = tellaSourceCandidates.some((value) =>
    value.includes("tella.tv") ||
    value.includes("prod-stream.tella.tv/media/manifest.m3u8") ||
    value.includes("prod-stream.tella.tv/media/rendition.m3u8")
  );
  if (platform && hasTellaSource) {
    const normalized = platform.toLowerCase();
    if (normalized === "circle" || normalized === "skool") {
      console.log(` Normalized platform from ${platform} -> Tella based on source URL`);
      platform = "Tella";
      platformInfo = { ...(platformInfo || {}), platform: "Tella" };
    }
  }

  console.log(" Platform detection:", {
    platformInfo: !!platformInfo,
    platform: platform,
    videoInfoPlatform: videoInfo?.platform,
    embedInfoPlatform: embedInfo?.platform,
    source: videoInfo?.platform
      ? "videoInfo"
      : embedInfo?.platform
      ? "embedInfo"
      : "url",
    url: request.url,
  });

  // Determine platform and download parameters (we'll create handler instances later)
  let platformName, handlerMethod, downloadArgs;
  const requestTabId = typeof request.tabId === "number" ? request.tabId : null;
  
  if (platform) {
    switch (platform.toLowerCase()) {
      case "loom":
        console.log(" Queuing Loom handler");
        platformName = "loom";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, request.password];
        break;
      case 'circle':
        console.log(" Queuing Circle handler");
        platformName = 'circle';
        handlerMethod = 'downloadVideo';
        // Circle handler expects videoInfo only
        downloadArgs = requestTabId != null ? [platformInfo, requestTabId] : [platformInfo];
        break;
      case "tella":
        console.log(" Queuing Tella handler");
        platformName = "tella";
        handlerMethod = "downloadVideo";
        downloadArgs = [platformInfo];
        break;
      case "youtube":
        console.log(" Queuing YouTube handler");
        platformName = "youtube";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
      case "wistia":
        console.log(" Queuing Wistia handler");
        platformName = "wistia";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
    case "skool":
      // Only route to Skool handler for native Skool videos.
      console.log(" Queuing Skool handler (native Skool video)");
      platformName = "skool";
      handlerMethod = 'downloadVideo';
      downloadArgs = [platformInfo];
      break;
      case "vimeo":
      default:
        console.log(" Queuing Vimeo handler (default)");
        platformName = "vimeo";
        handlerMethod = 'downloadVideo';
        downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
        break;
    }
  } else {
    // Fallback to URL-based detection ONLY if no platform is detected by detectors
    console.log(" No platform detected, using URL-based fallback routing");
    if (request.url && request.url.includes("loom.com")) {
      console.log(" URL-based queuing to Loom handler");
      platformName = "loom";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, request.password];
    } else if (
      request.url &&
      (request.url.includes("youtube.com") || request.url.includes("youtu.be"))
    ) {
      console.log(" URL-based queuing to YouTube handler");
      platformName = "youtube";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo];
    } else if (
      request.url &&
      (request.url.includes("wistia.com") || request.url.includes("wistia.net"))
    ) {
      console.log(" URL-based queuing to Wistia handler");
      platformName = "wistia";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
    } else if (
      request.url &&
      (request.url.includes("circle.so") || request.url.includes("circle.com"))
    ) {
      console.log(" URL-based queuing to Circle handler");
      platformName = 'circle';
      handlerMethod = 'downloadVideo';
      const fallbackInfo = platformInfo || { url: request.url, platform: 'Circle', title: 'Circle Video' };
      downloadArgs = requestTabId != null ? [fallbackInfo, requestTabId] : [fallbackInfo];
    } else if (
      request.url &&
      request.url.includes("tella.tv")
    ) {
      console.log(" URL-based queuing to Tella handler");
      platformName = "tella";
      handlerMethod = "downloadVideo";
      downloadArgs = [platformInfo || { url: request.url, platform: "Tella", title: "Tella Video" }];
    } else if (
      request.url &&
      (request.url.includes("skool.com") ||
        request.url.includes("video.skool.com"))
    ) {
      console.log(" URL-based queuing to Skool handler");
      platformName = "skool";
      handlerMethod = 'downloadVideo';
      downloadArgs = [platformInfo];
    } else {
      console.log(" URL-based queuing to Vimeo handler (default)");
      platformName = "vimeo";
      handlerMethod = 'downloadVideo';
      downloadArgs = [request.url, platformInfo, request.selectedQualityIndex];
    }
  }

  // Post-routing sanity: if routed to Skool but URLs/DOM hint Wistia, re-route to Wistia
  try {
    if (platformName === 'skool' && platformInfo) {
      const wistiaUrlHint = [platformInfo.url, platformInfo.videoLink, platformInfo.m3u8Url]
        .filter(Boolean)
        .find((u) => /wistia\.(com|net)/.test(String(u)));
      const element = platformInfo.element;
      const isWistiaDom = !!(
        (element && (element.classList?.contains('wistia_embed') || String(element.className||'').includes('wistia_async_'))) ||
        document?.querySelector?.('.wistia_embed, [class*="wistia_async_"]')
      );

      if (wistiaUrlHint || isWistiaDom) {
        console.log(' Re-routing Skool-detected video to Wistia handler based on DOM/URL hints');
        platformName = 'wistia';
        handlerMethod = 'downloadVideo';
        const finalUrl = wistiaUrlHint || request.url || platformInfo.url || '';
        downloadArgs = [finalUrl, platformInfo, request.selectedQualityIndex];
      }
    }
  } catch (_) {}

  if (!platformName) {
    console.error(" No platform found for download request");
    if (sendResponse) {
      sendResponse({ success: false, error: "No platform found for this video type" });
    }
    return;
  }

  // Create downloadId-aware utils that will be shared between function and queue setup
  const downloadIdAwareUtils = {
    ...sharedUtils,
    currentDownloadId: null, // Will be set when we know the actual download ID
    sendProgressToPopup: (percentage, status, speed = "") => {
      // Always use the currentDownloadId we set, no fallback needed since we set it explicitly
      const downloadId = downloadIdAwareUtils.currentDownloadId;
      return sendProgressToPopup(percentage, status, speed, downloadId);
    }
  };

  // Create a wrapper function that creates an isolated handler instance
  const downloadFunction = async (videoInfoArg, abortSignal) => {
    // Create a fresh handler instance with isolated state for this download
    const handler = createHandlerForDownload(platformName, downloadIdAwareUtils.currentDownloadId);
    
    // Bridge AbortSignal into the handler's isolated utils so existing
    // getGlobalState().downloadCancelled checks work per-download
    try {
      if (abortSignal && typeof handler?.utils?.attachAbortSignal === 'function') {
        handler.utils.attachAbortSignal(abortSignal);
      }
    } catch (_) {}
    
    // Execute the download with the isolated handler
    return await handler[handlerMethod](...downloadArgs);
  };

  try {
    // Add to queue and get download ID  
    const videoInfoForQueue = platformInfo || { 
      title: `Video from ${request.url}`, 
      platform,
      url: request.url 
    };
    
    // Ensure title exists
    if (!videoInfoForQueue.title && request.url) {
      videoInfoForQueue.title = `Video from ${new URL(request.url).hostname}`;
    }
    
    // Create the download ID first so we can set it in utils before queuing
    const downloadId = generateDownloadId();
    
    // Set the download ID in the utils BEFORE queuing
    downloadIdAwareUtils.currentDownloadId = downloadId;
    
    // Queue the download with the utils that have the correct downloadId
    const queuedDownloadId = queueDownload(
      videoInfoForQueue, 
      { downloadVideo: downloadFunction }, 
      'downloadVideo',
      downloadIdAwareUtils,
      downloadId,  // Pass the pre-generated downloadId
      reservation
    );
    admission.queued = true;
    downloadIdAwareUtils.currentDownloadId = queuedDownloadId;
    console.log(` Download queued successfully with ID: ${queuedDownloadId}`);
    
    // Send immediate response with queue status
    const queueStatus = getQueueStatus();
    if (sendResponse) {
      sendResponse({
        success: true,
        message: `Download queued successfully. Position: ${queueStatus.queued + queueStatus.downloading}`,
        downloadId: queuedDownloadId,
        queueStatus,
      });
    }

  } catch (error) {
    console.error(" Error queuing download:", error);
    sendDownloadError(error.message);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleCancelDownload(request, sender, sendResponse) {
  console.log(" Processing cancelDownload request with queue system");
  
  const queueStatus = getQueueStatus();
  console.log(` Queue state: ${queueStatus.downloading} downloading, ${queueStatus.queued} queued`);

  try {
    if (request.downloadId) {
      // Cancel specific download
      const success = await cancelDownload(request.downloadId);
      if (success) {
        console.log(` Cancelled specific download: ${request.downloadId}`);
        if (sendResponse) {
          sendResponse({ success: true, message: `Download ${request.downloadId} cancelled` });
        }
      } else {
        console.log(` Download not found for cancellation: ${request.downloadId}`);
        if (sendResponse) {
          sendResponse({ success: false, error: "Download not found" });
        }
      }
    } else {
      await cancelAllDownloads();
      console.log(" All downloads cancelled");

      if (sendResponse) {
        sendResponse({
          success: true,
          message: "All downloads cancelled",
        });
      }
    }
  } catch (error) {
    console.error(" Error in cancelDownload:", error);
    if (sendResponse) {
      sendResponse({
        success: false,
        error: `Cancel failed: ${error.message}`,
      });
    }
  }
}

function handleGetQueueStatus(request, sender, sendResponse) {
  console.log(" Processing getQueueStatus request");
  
  try {
    const queueStatus = getQueueStatus();
    const queueItems = downloadTaskRegistry.getQueuedEntries().map((item) => ({
      id: item.id,
      title: item.videoInfo?.title,
      platform: item.videoInfo?.platform,
      status: item.status,
      timestamp: item.queueTimestamp,
    }));

    const activeDownloads = downloadTaskRegistry.getProgressSnapshot();

    if (sendResponse) {
      sendResponse({
        success: true,
        queueStatus,
        queueItems,
        activeDownloads, // Add active downloads for cross-tab sync
        maxConcurrent: maxConcurrentDownloads
      });
    }
  } catch (error) {
    console.error(" Error getting queue status:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

async function handleCancelQueuedDownload(request, sender, sendResponse) {
  console.log(` Processing cancelQueuedDownload request for ID: ${request.downloadId}`);
  
  try {
    const success = await cancelDownload(request.downloadId);
    if (sendResponse) {
      sendResponse({ 
        success, 
        message: success ? "Download cancelled" : "Download not found"
      });
    }
  } catch (error) {
    console.error(" Error cancelling queued download:", error);
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

function handleRegisterSkoolDownload(request, sender, sendResponse) {
  console.log(` Registering Skool download: ${request.downloadId}`);
  if (request.downloadId) {
    const parentId = request.parentDownloadId || request.downloadId;
    downloadTaskRegistry.attachChromeDownload(parentId, request.downloadId);
  }
  sendResponse?.({ success: true });
}

function handleUnregisterSkoolDownload(request, sender, sendResponse) {
  console.log(` Unregistering Skool download: ${request.downloadId} (success: ${request.success})`);
  if (request.downloadId) {
    downloadTaskRegistry.detachChromeDownload(request.downloadId);
  }
  sendResponse?.({ success: true });
}

function handleCheckDownloadStatus(request, sender, sendResponse) {
  const activeEntries = downloadTaskRegistry.getActiveEntries();
  const chromeIds = downloadTaskRegistry.getTrackedChromeDownloadIds();
  const isDownloadActive = activeEntries.length > 0 || chromeIds.length > 0;

  if (sendResponse) {
    sendResponse({
      success: true,
      inProgress: isDownloadActive,
      activeCount: activeEntries.length,
      activeIds: activeEntries.map((entry) => entry.id),
      progress: currentDownloadProgress,
      cancelled: false,
    });
  }
}

async function handleClearCompletedDownloads(request, sender, sendResponse) {
  try {
    await pruneGlobalDownloadStateNow();
    sendResponse?.({ success: true });
  } catch (error) {
    console.error(' Error clearing completed downloads:', error);
    sendResponse?.({ success: false, error: error?.message || String(error) });
  }
}

async function handleTestOffscreen(request, sender, sendResponse) {
  console.log(" Processing testOffscreen request");
  try {
    await createOffscreenDocument();

    const testId = Math.random().toString(36).substring(7);

    const testResult = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error("Offscreen document test timed out"));
      }, 5000);

      const listener = (message) => {
        if (message.type === "PONG" && message.testId === testId) {
          clearTimeout(timeout);
          chrome.runtime.onMessage.removeListener(listener);
          resolve(true);
        }
      };

      chrome.runtime.onMessage.addListener(listener);
      chrome.runtime.sendMessage({ type: "PING", testId: testId });
    });

    if (sendResponse) {
      sendResponse({ success: true, message: "Offscreen test passed!" });
    }
  } catch (error) {
    if (sendResponse) {
      sendResponse({ success: false, error: error.message });
    }
  }
}

function handleSaveDOM(request, sender, sendResponse) {
  try {
    const { domContent } = request;
    const blob = new Blob([domContent], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({
      url: url,
      filename: "dom.txt",
      saveAs: false,
    });
  } catch (e) {
    console.error("Error saving DOM", e);
  }
}

function handleFireAndForgetMessages(request, sender, sendResponse) {
  switch (request.type) {
    case "OFFSCREEN_PROGRESS":
      // Heartbeat/progress for an in-flight offscreen job; consumed by
      // utils/offscreen-response.js listeners in the handlers.
      break;
    case "TELEMETRY_LOG":
      // Ignore legacy telemetry messages without interrupting download processing.
      break;
    case "MERGE_COMPLETE":
      console.log(
        ` Merge complete for request: ${request.requestId}, cleaning up...`
      );
      sendDownloadComplete("Processing complete!");
      break;
    case "FASTSTREAM_OFFSCREEN_READY":
      // Offscreen FastStream document signaled it is ready. This is already
      // handled during createOffscreenDocument via a dedicated listener, but
      // it can still arrive here and trigger the generic "Unhandled message"
      // warning. Handle explicitly to avoid noisy logs and keep state in sync.
      try { offscreenCreated = true; } catch (_) {}
      console.log(" Offscreen (FastStream) document is ready.");
      break;
    case "OFFSCREEN_DOCUMENT_READY":
      console.log(" Offscreen document is ready.");
      break;
    case "OFFSCREEN_ERROR":
      console.log(" Offscreen document error received.");
      break;
    case "DEBUG_MESSAGE":
      // Reduced verbose debug logging - only show errors and important milestones
      if (request.message.includes('') || request.message.includes('') && (request.message.includes('completed') || request.message.includes('failed'))) {
        console.log(` OFFSCREEN: ${request.message}`);
      }
      break;
    case "DOWNLOAD_PROCESSED_FILE":
      console.log(
        ` Processing download request: ${request.fileName} (${(
          request.size /
          1024 /
          1024
        ).toFixed(2)} MB)`
      );
      try {
        chrome.downloads.download(
          {
            url: request.blobUrl,
            filename: request.fileName,
            saveAs: true,
          },
          (downloadId) => {
            if (chrome.runtime.lastError) {
              console.error(" Download error:", chrome.runtime.lastError);
              sendDownloadError("Failed to save the final file.");
            } else {
              console.log(` Download started with ID: ${downloadId}`);
              sendDownloadComplete("Download completed!");
              setTimeout(() => {
                try {
                  URL.revokeObjectURL(request.blobUrl);
                  console.log(
                    ` Revoked blob URL for download: ${downloadId}`
                  );
                } catch (error) {
                  console.log(` Could not revoke blob URL: ${downloadId}`);
                }
              }, 10000);
            }
          }
        );
      } catch (error) {
        console.error(" Error initiating download:", error);
      }
      break;
    case "videoDetected":
      console.log(" Video detected:", request.videoInfo);
      {
        const tabId = sender?.tab?.id;
        const cachedVideo = {
          ...request.videoInfo,
          tabId: typeof tabId === "number" ? tabId : null,
          timestamp: Date.now(),
        };
        const storagePayload = { detectedVideo: cachedVideo };
        if (typeof tabId === "number") {
          storagePayload[`detectedVideo:${tabId}`] = cachedVideo;
        }
        chrome.storage.local.set(storagePayload);
      }
      break;
    case "PONG":
      console.log(` Received PONG with testId: ${request.testId}`);
      break;
    case "DOWNLOAD_COMPLETE":
      console.log(" Download completion notification received:", request.fileName || "unknown");
      // Check if this is actually a processed file that needs downloading
      if (request.blobUrl && request.fileName) {
        console.log(
          ` Processing download request: ${request.fileName} (${(
            (request.size || 0) /
            1024 /
            1024
          ).toFixed(2)} MB)`
        );
        try {
          chrome.downloads.download(
            {
              url: request.blobUrl,
              filename: request.fileName,
              saveAs: true,
            },
            (downloadId) => {
              if (chrome.runtime.lastError) {
                console.error(" Download error:", chrome.runtime.lastError);
                sendDownloadError("Failed to save the final file.");
              } else {
                console.log(` Download started with ID: ${downloadId}`);
                setTimeout(() => {
                  try {
                    URL.revokeObjectURL(request.blobUrl);
                    console.log(
                      ` Revoked blob URL for download: ${downloadId}`
                    );
                  } catch (error) {
                    console.log(` Could not revoke blob URL: ${downloadId}`);
                  }
                }, 10000);
              }
            }
          );
        } catch (error) {
          console.error(" Error initiating download:", error);
        }
      } else {
        // Regular completion notification
        sendDownloadComplete(`Download completed: ${request.fileName || "unknown"}`);
      }
      break;
    case "DOWNLOAD_BLOB_URL": {
      const normalizeMediaDownloadFileName = (name, mimeType = '') => {
        const safeName = String(name || 'video.mp4').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video.mp4';
        const ext = mimeType.includes('webm') ? 'webm' : 'mp4';
        if (mimeType.includes('video/') || mimeType.includes('audio/')) {
          if (/\.(mp4|m4a|webm|mkv|mov)$/i.test(safeName)) return safeName;
          if (/\.txt$/i.test(safeName)) return safeName.replace(/\.txt$/i, `.${ext}`);
          return `${safeName}.${ext}`;
        }
        return safeName;
      };
      const fileName = normalizeMediaDownloadFileName(request.fileName || 'video.mp4', request.mimeType || '');
      const blobUrl = request.blobUrl || request.url;
      console.log('[YT-FILENAME-FIX-20260523] DOWNLOAD_BLOB_URL request', {
        requestedFileName: request.fileName,
        normalizedFileName: fileName,
        mimeType: request.mimeType || '',
        urlScheme: typeof blobUrl === 'string' ? blobUrl.split(':')[0] : 'unknown'
      });
      if (!blobUrl) {
        sendDownloadError('Missing blob URL for download');
        break;
      }
      chrome.downloads.download({ url: blobUrl, filename: fileName, saveAs: true, conflictAction: 'uniquify' }, (chromeDownloadId) => {
        const err = chrome.runtime?.lastError;
        if (err) {
          console.error(' Blob URL download failed:', err.message || err);
          sendDownloadError(`Download failed: ${err.message || err}`);
          sendResponse?.({ success: false, error: err.message || String(err) });
          return;
        }
        console.log('[YT-FILENAME-FIX-20260523] Blob URL download started:', { fileName, chromeDownloadId });
        sendDownloadComplete(`Download completed: ${request.notificationName || fileName}`);
        sendResponse?.({ success: true, chromeDownloadId });
      });
      break;
    }
    case "DOWNLOAD_COMPLETE_NOTIFICATION":
      console.log(" Download completion notification received:", request.fileName);
      try {
        let targetIds = [];
        if (request.downloadId) {
          targetIds = [request.downloadId];
        } else {
          const activeIds = downloadTaskRegistry.getActiveDownloadIds();
          if (activeIds.length === 1) {
            targetIds = [activeIds[0]];
          }
        }

        for (const id of targetIds) {
          sendProgressToPopup(
            100,
            `Download completed: ${request.fileName || "file"}`,
            "",
            id
          );
        }
      } catch (_) {}
      sendDownloadComplete(`Download completed: ${request.fileName}`);
      break;
    case "MERGE_SEPARATE_AV_RESPONSE":
      console.log(" DASH stream merge completed:", request.requestId);
      sendDownloadComplete("Download completed!");
      break;
    case "MERGE_SEGMENTS_RESPONSE":
      // A failed merge is reported by the handler that started it; it is never "completed".
      if (request.success === false) break;
      console.log(" HLS segments merge completed:", request.requestId);
      sendDownloadComplete("Download completed!");
      break;
    default:
      if (request.action) {
        console.warn(" Unknown action received:", request.action);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: `Unknown action: ${request.action}`,
          });
        }
      } else {
        console.warn(" Unhandled message:", request);
        if (sendResponse) {
          sendResponse({
            success: false,
            error: "Unhandled message type",
          });
        }
      }
  }
}

// =================================================================================
// UI STATE GUARDS (Action button enabled/disabled by URL)
// =================================================================================

try {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (!tab?.url) return;
    if (isBlockedUrl(tab.url)) {
      try { chrome.action.disable(tabId); } catch (_) {}
    } else {
      try { chrome.action.enable(tabId); } catch (_) {}
    }
  });

  chrome.tabs.onActivated.addListener(async (activeInfo) => {
    try {
      const tab = await chrome.tabs.get(activeInfo.tabId);
      if (!tab?.url) return;
      if (isBlockedUrl(tab.url)) {
        try { chrome.action.disable(tab.id); } catch (_) {}
      } else {
        try { chrome.action.enable(tab.id); } catch (_) {}
      }
    } catch (_) {}
  });
} catch (_) {}

// =================================================================================
// DOWNLOAD LISTENERS
// =================================================================================

chrome.downloads.onChanged.addListener((downloadDelta) => {
  const chromeDownloadId = downloadDelta.id;
  const downloadId = downloadTaskRegistry.getDownloadIdForChromeId(chromeDownloadId);

  if (downloadId) {
    chrome.downloads.search({ id: chromeDownloadId }, (downloads) => {
      if (!downloads || downloads.length === 0) {
        return;
      }

      const info = downloads[0];
      const totalBytes = info.totalBytes || 0;
      const received = info.bytesReceived || 0;
      const percentage = totalBytes > 0 ? Math.min(100, Math.round((received / totalBytes) * 100)) : 0;
      let statusMessage = 'Downloading...';

      if (totalBytes > 0 && info.state === 'in_progress') {
        const mbReceived = (received / 1024 / 1024).toFixed(1);
        const mbTotal = (totalBytes / 1024 / 1024).toFixed(1);
        statusMessage = `Downloading... ${mbReceived}/${mbTotal} MB`;
      }

      if (info.state === 'in_progress') {
        sendProgressToPopup(percentage, statusMessage, '', downloadId);
      } else if (info.state === 'complete') {
        sendProgressToPopup(100, 'Completed', '', downloadId);
        resolvePendingChromeDownload(chromeDownloadId, true);
        downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
      } else if (info.state === 'interrupted') {
        const message = info.error ? `Download interrupted: ${info.error}` : 'Download interrupted';
        sendProgressToPopup(percentage, message, '', downloadId);
        rejectPendingChromeDownload(chromeDownloadId, new Error(message));
        downloadTaskRegistry.detachChromeDownload(chromeDownloadId);
      }
    });
  }

  const hasActiveWork = downloadTaskRegistry.getActiveCount() > 0 || downloadTaskRegistry.getTrackedChromeDownloadIds().length > 0;
  if (!hasActiveWork) {
    scheduleOffscreenIdleClose();
  }
});

// Clean up offscreen document when extension shuts down
chrome.runtime.onSuspend.addListener(() => {
  console.log(" Extension suspending, cleaning up offscreen document...");
  closeOffscreenDocument().catch(console.error);
});

console.log(" Universal background script loaded and listening for events.");
// Ensure DNR rules for googlevideo and Skool video hosts (add Origin/Referer)
async function ensureDnrRules() {
  try {
    // YouTube: googlevideo.com (media) ---------------------------------------
    const rule = {
      id: 10001,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' }
        ]
      },
      condition: {
        requestDomains: ['googlevideo.com'],
        resourceTypes: ['xmlhttprequest','media','main_frame','other']
      }
    };
    // YouTube site calls -----------------------------------------------------
    const rule2 = {
      id: 10002,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['www.youtube.com'],
        resourceTypes: ['xmlhttprequest','other']
      }
    };
    // YouTube internal API ---------------------------------------------------
    const rule3 = {
      id: 10003,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.youtube.com' },
          { header: 'referer', operation: 'set', value: 'https://www.youtube.com/' },
          { header: 'x-origin', operation: 'set', value: 'https://www.youtube.com' }
        ]
      },
      condition: {
        requestDomains: ['youtubei.googleapis.com'],
        resourceTypes: ['xmlhttprequest','other']
      }
    };

    // Skool: Manifest host (HLS master/variant playlists) -------------------
    const skoolRuleManifest = {
      id: 10011,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['stream.video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };

    // Skool: Segment CDN host (TS/CMF segments) -----------------------------
    const skoolRuleSegments = {
      id: 10012,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['fastly.video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    // Skool: Generic video host (catch-all for other subdomains) ------------
    const skoolRuleSegmentsGeneric = {
      id: 10013,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['video.skool.com'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    // New: BunnyCDN VOD domains used by some Skool videos ------------------
    const skoolRuleBunny = {
      id: 10014,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [
          { header: 'origin', operation: 'set', value: 'https://www.skool.com' },
          { header: 'referer', operation: 'set', value: 'https://www.skool.com/' }
        ]
      },
      condition: {
        requestDomains: ['b-cdn.net'],
        resourceTypes: ['xmlhttprequest','media','other']
      }
    };
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [10001, 10002, 10003, 10011, 10012, 10013, 10014],
      addRules: [rule, rule2, rule3, skoolRuleManifest, skoolRuleSegments, skoolRuleSegmentsGeneric, skoolRuleBunny]
    });
    console.log(' DNR rule installed for googlevideo headers');
    console.log(' DNR rule installed for youtubei headers');
    console.log(' DNR rules installed for Skool video hosts (manifest + segments)');
    console.log(' DNR rule installed for BunnyCDN (b-cdn.net) video hosts');
  } catch (e) {
    console.warn(' Failed to install DNR rule:', e?.message);
  }
}

// Kick off DNR setup
ensureDnrRules();
