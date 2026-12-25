// =================================================================================
// CIRCLE HANDLER
// =================================================================================

// ---------------------------------------------------------------------------------
// Video quality preference (Circle native videos)
// ---------------------------------------------------------------------------------
// One user setting, stored in chrome.storage.local, limits the resolution that
// Circle native downloads pick from an HLS master playlist:
//   best  - highest bandwidth variant (the behaviour before this setting existed)
//   1080 / 720 / 480 / 360 - highest variant whose height is <= the limit; if no
//          variant qualifies, the lowest available variant.
// When no variant declares RESOLUTION, a limit falls back to typical bandwidth
// ceilings for that height (see BANDWIDTH_CEILINGS); "best" keeps bandwidth order.
// Kept in this file (not a new module) so the handler's import graph is unchanged.
//
// The popup control (popup-quality-setting.js) is a classic script and repeats
// the storage key and option values; the circle-quality tests assert they match.

export const VIDEO_QUALITY_STORAGE_KEY = "circleVideoQuality";
export const DEFAULT_VIDEO_QUALITY = "best";
export const VIDEO_QUALITY_OPTIONS = Object.freeze(["best", "1080", "720", "480", "360"]);

// Upper bandwidth (bits/s) for a variant to count as "at most N p" when the
// playlist does not declare RESOLUTION. Each ceiling sits between typical
// Mux/Bunny ladder rates for that height and the next one up
// (about 0.8, 1.4, 2.8 and 5 Mbps for 360/480/720/1080p).
export const BANDWIDTH_CEILINGS = Object.freeze({
  1080: 7000000,
  720: 4000000,
  480: 2000000,
  360: 1000000,
});

const AUDIO_ONLY_CODEC = /^(mp4a|ac-3|ec-3|opus|flac|mp3|vorbis)/i;

export function normalizeQualityPreference(value) {
  const text = String(value ?? "").trim().toLowerCase().replace(/p$/, "");
  return VIDEO_QUALITY_OPTIONS.includes(text) ? text : DEFAULT_VIDEO_QUALITY;
}

export function qualityLimitHeight(preference) {
  const normalized = normalizeQualityPreference(preference);
  return normalized === DEFAULT_VIDEO_QUALITY ? null : Number(normalized);
}

export function describeQualityPreference(preference) {
  const normalized = normalizeQualityPreference(preference);
  return normalized === DEFAULT_VIDEO_QUALITY ? "Best available" : `Up to ${normalized}p`;
}

export function parseResolution(resolution) {
  const match = /^(\d+)x(\d+)$/i.exec(String(resolution || "").trim());
  if (!match) return { width: null, height: null };
  return { width: Number(match[1]), height: Number(match[2]) };
}

function isAudioOnlyVariant(variant) {
  if (variant.height) return false;
  const codecs = String(variant.codecs || "")
    .split(",")
    .map((codec) => codec.trim())
    .filter(Boolean);
  return codecs.length > 0 && codecs.every((codec) => AUDIO_ONLY_CODEC.test(codec));
}

const byBandwidth = (a, b) => (a.bandwidth || 0) - (b.bandwidth || 0);
const byHeightThenBandwidth = (a, b) => a.height - b.height || byBandwidth(a, b);

function highestBandwidth(variants) {
  // Same tie-break as the original reduce: the first of equal bandwidths wins.
  return variants.reduce((best, current) =>
    (current.bandwidth || 0) > (best.bandwidth || 0) ? current : best
  );
}

/**
 * Pick one variant from parsed #EXT-X-STREAM-INF entries.
 * @param {Array<{bandwidth:number,height?:number|null,codecs?:string}>} variants
 * @param {string} preference - one of VIDEO_QUALITY_OPTIONS
 * @returns {{variant:object, reason:string}}
 */
export function selectVariantByQuality(variants, preference = DEFAULT_VIDEO_QUALITY) {
  const list = Array.isArray(variants) ? variants.filter(Boolean) : [];
  if (list.length === 0) {
    throw new Error("No streams found in master playlist");
  }

  const videoVariants = list.filter((variant) => !isAudioOnlyVariant(variant));
  const candidates = videoVariants.length > 0 ? videoVariants : list;
  const limit = qualityLimitHeight(preference);

  if (limit === null) {
    return { variant: highestBandwidth(candidates), reason: "best" };
  }

  const withHeight = candidates.filter((variant) => Number(variant.height) > 0);
  if (withHeight.length > 0) {
    const eligible = withHeight.filter((variant) => variant.height <= limit);
    if (eligible.length > 0) {
      return { variant: [...eligible].sort(byHeightThenBandwidth).pop(), reason: "height-limit" };
    }
    return { variant: [...withHeight].sort(byHeightThenBandwidth)[0], reason: "lowest-available" };
  }

  const ceiling = BANDWIDTH_CEILINGS[limit];
  const eligible = candidates.filter((variant) => (variant.bandwidth || 0) <= ceiling);
  if (eligible.length > 0) {
    return { variant: highestBandwidth(eligible), reason: "bandwidth-limit" };
  }
  return { variant: [...candidates].sort(byBandwidth)[0], reason: "lowest-available" };
}

/**
 * Read the saved preference. Never throws; unknown or missing values mean "best".
 */
export async function readQualityPreference(storageArea = globalThis.chrome?.storage?.local) {
  try {
    if (!storageArea?.get) return DEFAULT_VIDEO_QUALITY;
    const data = await storageArea.get([VIDEO_QUALITY_STORAGE_KEY]);
    return normalizeQualityPreference(data?.[VIDEO_QUALITY_STORAGE_KEY]);
  } catch (_) {
    return DEFAULT_VIDEO_QUALITY;
  }
}

const isHlsUrl = (value) => typeof value === "string" && /\.m3u8(?:$|[?#])/i.test(value);

// Log only the host: Circle media URLs carry signed tokens in the path and query.
const hostForLog = (value) => {
  try {
    return new URL(String(value)).host || "unknown-host";
  } catch (_) {
    return "unparsable-url";
  }
};

export class CircleHandler {
  constructor(utils) {
    this.utils = utils;
  }

  isMissingReceiverError(error) {
    const message = String(error?.message || error || "");
    return (
      message.includes("Receiving end does not exist") ||
      message.includes("Could not establish connection")
    );
  }

  async ensureContentScriptReady(tabId) {
    if (typeof tabId !== "number") {
      throw new Error("Invalid tab id for Circle content script injection.");
    }

    try {
      await chrome.scripting.insertCSS({
        target: { tabId, allFrames: true },
        files: ["styles/overlay-buttons.css"],
      });
    } catch (_) {}

    try {
      await chrome.scripting.executeScript({
        target: { tabId, allFrames: true },
        files: ["site-config.js", "logger.js", "content-enhanced-modular.js"],
      });
    } catch (error) {
      throw new Error(
        `Failed to inject Circle content script: ${error?.message || String(error)}`
      );
    }

    // Give the runtime listener a brief moment to register.
    await new Promise((resolve) => setTimeout(resolve, 80));
  }

  async sendMessageWithRecovery(tabId, payload, options = { frameId: 0 }) {
    try {
      return await chrome.tabs.sendMessage(tabId, payload, options);
    } catch (error) {
      if (!this.isMissingReceiverError(error)) {
        throw error;
      }

      console.warn(
        "Circle content receiver missing. Reinjecting content script and retrying once..."
      );
      await this.ensureContentScriptReady(tabId);
      return await chrome.tabs.sendMessage(tabId, payload, options);
    }
  }

  // Provide registry accessor consistent with other handlers if needed
  getRegistry() {
    return this.utils?.downloadTaskRegistry || this.utils?.registry || { trackChromeDownload: () => {} };
  }

  isDownloadCancelled() {
    try {
      const state = this.utils?.getGlobalState?.();
      return !!state?.downloadCancelled;
    } catch (_) {
      return false;
    }
  }

  /**
   * Safely returns the current download ID associated with this handler
   */
  getCurrentDownloadId() {
    return this.utils && this.utils.currentDownloadId
      ? this.utils.currentDownloadId
      : null;
  }

  decodeBase64ToBytes(value) {
    const normalized = String(value || "").trim().replace(/^data:[^,]+,/, "");
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  isArrayBufferLike(value) {
    const tag = Object.prototype.toString.call(value);
    return tag === "[object ArrayBuffer]" || tag === "[object SharedArrayBuffer]";
  }

  normalizeProxyBinaryData(data) {
    if (data == null) {
      return null;
    }
    if (data instanceof Uint8Array) {
      return data;
    }
    if (ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    }
    if (this.isArrayBufferLike(data)) {
      return new Uint8Array(data);
    }
    if (Array.isArray(data)) {
      return new Uint8Array(data);
    }
    if (typeof data === "string") {
      return this.decodeBase64ToBytes(data);
    }
    if (typeof data === "object") {
      if (Array.isArray(data.data)) {
        return new Uint8Array(data.data);
      }
      if (typeof data.length === "number") {
        try {
          return Uint8Array.from(data);
        } catch (_) {}
      }
      const numericKeys = Object.keys(data)
        .filter((key) => /^\d+$/.test(key))
        .sort((a, b) => Number(a) - Number(b));
      if (numericKeys.length > 0) {
        return new Uint8Array(numericKeys.map((key) => Number(data[key]) || 0));
      }
    }
    return null;
  }

  normalizeProxyArrayBuffer(data) {
    const bytes = this.normalizeProxyBinaryData(data);
    if (!bytes) {
      return null;
    }
    if (
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength &&
      this.isArrayBufferLike(bytes.buffer)
    ) {
      return bytes.buffer;
    }
    return bytes.slice().buffer;
  }

  describeProxyResponse(response) {
    const data = response?.data;
    const jsType = typeof data;
    const ctor =
      data == null
        ? "null"
        : data?.constructor?.name || Object.prototype.toString.call(data);
    const length =
      data?.byteLength ??
      data?.length ??
      (typeof data === "string" ? data.length : "n/a");
    const keys =
      data && jsType === "object" ? Object.keys(data).slice(0, 5).join(",") : "";
    return [
      `dataType=${response?.dataType || "unknown"}`,
      `contentType=${response?.contentType || "unknown"}`,
      `jsType=${jsType}`,
      `ctor=${ctor}`,
      `length=${length}`,
      keys ? `keys=${keys}` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }

  async makeProxiedRequest(tabId, url, options = {}, responseType = "binary") {
    return await this.sendMessageWithRecovery(tabId, {
      action: "proxyAuthenticatedRequest",
      url,
      options,
      responseType,
    });
  }

  extractProxyBytes(response) {
    if (response?.dataType === "base64" && typeof response?.data === "string") {
      return this.decodeBase64ToBytes(response.data);
    }
    if (response?.dataType === "text" && typeof response?.data === "string") {
      return new TextEncoder().encode(response.data);
    }
    const bytes = this.normalizeProxyBinaryData(response?.data);
    if (!bytes) {
      throw new Error(
        `Invalid proxy binary response format (${this.describeProxyResponse(response)})`
      );
    }
    return bytes;
  }

  extractProxyText(response) {
    if (typeof response?.data === "string" && response?.dataType === "base64") {
      const arrayBuffer = this.normalizeProxyArrayBuffer(response.data);
      if (!arrayBuffer) {
        throw new Error(
          `Invalid proxy base64 text response format (${this.describeProxyResponse(response)})`
        );
      }
      return new TextDecoder().decode(arrayBuffer);
    }
    if (typeof response?.data === "string" && response?.dataType !== "arrayBuffer") {
      return response.data;
    }
    const arrayBuffer = this.normalizeProxyArrayBuffer(response?.data);
    if (!arrayBuffer) {
      throw new Error(
        `Invalid proxy text response format (${this.describeProxyResponse(response)})`
      );
    }
    return new TextDecoder().decode(arrayBuffer);
  }

  toArrayBuffer(bytes) {
    if (this.isArrayBufferLike(bytes)) {
      return bytes;
    }
    if (!(bytes instanceof Uint8Array)) {
      const normalized = this.normalizeProxyBinaryData(bytes);
      if (!normalized) {
        return null;
      }
      bytes = normalized;
    }
    if (
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength &&
      this.isArrayBufferLike(bytes.buffer)
    ) {
      return bytes.buffer;
    }
    return bytes.slice().buffer;
  }

  resolveAuthenticatedUrl(resourceUrl, baseUrl) {
    const resolved = new URL(resourceUrl, baseUrl);
    const base = new URL(baseUrl);
    const authParamPattern = /token|signature|expires|policy|key|auth|session|cdn/i;

    for (const [key, value] of base.searchParams.entries()) {
      if (!authParamPattern.test(key)) {
        continue;
      }
      if (!resolved.searchParams.has(key)) {
        resolved.searchParams.set(key, value);
      }
    }

    return resolved.toString();
  }

  async getQualityPreference() {
    return await readQualityPreference();
  }

  extractBestStreamFromMaster(manifestText, baseUrl, qualityPreference = DEFAULT_VIDEO_QUALITY) {
    const lines = manifestText.split("\n");
    const streams = [];
    const audioGroups = new Map();

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line.startsWith("#EXT-X-MEDIA:") || !line.includes("TYPE=AUDIO")) {
        continue;
      }

      const groupId = (line.match(/GROUP-ID="([^"]+)"/) || [])[1];
      const uri = (line.match(/URI="([^"]+)"/) || [])[1];
      const isDefault = /DEFAULT=YES/.test(line);
      const name = (line.match(/NAME="([^"]+)"/) || [])[1] || null;
      const language = (line.match(/LANGUAGE="([^"]+)"/) || [])[1] || null;
      if (!groupId || !uri) {
        continue;
      }

      const absoluteUrl = this.resolveAuthenticatedUrl(uri, baseUrl);
      const existing = audioGroups.get(groupId) || [];
      existing.push({ uri: absoluteUrl, isDefault, name, language });
      audioGroups.set(groupId, existing);
    }

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line.startsWith("#EXT-X-STREAM-INF:")) {
        continue;
      }

      const nextLine = (lines[index + 1] || "").trim();
      if (!nextLine || nextLine.startsWith("#")) {
        continue;
      }

      const bandwidth = parseInt((line.match(/BANDWIDTH=(\d+)/) || [])[1] || "0", 10);
      const resolution = (line.match(/RESOLUTION=([^,]+)/) || [])[1] || "unknown";
      const { width, height } = parseResolution(resolution);
      const codecs = (line.match(/CODECS="([^"]+)"/) || [])[1] || "";
      const audioGroupId = (line.match(/AUDIO="([^"]+)"/) || [])[1] || null;
      const absoluteStreamUrl = this.resolveAuthenticatedUrl(nextLine, baseUrl);

      let audioUrl = null;
      if (audioGroupId && audioGroups.has(audioGroupId)) {
        const groupList = audioGroups.get(audioGroupId) || [];
        const preferred = groupList.find((entry) => entry.isDefault) || groupList[0];
        audioUrl = preferred?.uri || null;
      }

      streams.push({
        url: absoluteStreamUrl,
        bandwidth,
        resolution,
        width,
        height,
        codecs,
        audioGroupId,
        audioUrl,
      });
    }

    if (streams.length === 0) {
      throw new Error("No streams found in master playlist");
    }

    const preference = normalizeQualityPreference(qualityPreference);
    const { variant: bestStream, reason } = selectVariantByQuality(streams, preference);

    return {
      videoUrl: bestStream.url,
      audioUrl: bestStream.audioUrl,
      audioGroupId: bestStream.audioGroupId,
      height: bestStream.height || null,
      bandwidth: bestStream.bandwidth || 0,
      resolution: bestStream.resolution,
      qualityPreference: preference,
      selectionReason: reason,
      variantCount: streams.length,
    };
  }

  parseM3U8Manifest(manifestText, baseUrl, options = {}) {
    const lines = manifestText.split("\n");
    const segments = [];
    const audioSegments = [];
    const forceAudio = !!options.forceAudio;
    let totalDuration = 0;
    let currentDuration = 0;
    let initSegmentUrl = null;

    if (manifestText.includes("#EXT-X-STREAM-INF")) {
      throw new Error("MASTER_PLAYLIST_DETECTED");
    }

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();

      if (!line) {
        continue;
      }

      if (line.startsWith("#EXT-X-MAP:")) {
        const uri = (line.match(/URI="([^"]+)"/) || [])[1];
        if (uri) {
          initSegmentUrl = this.resolveAuthenticatedUrl(uri, baseUrl);
        }
        continue;
      }

      if (line.startsWith("#EXTINF:")) {
        const durationMatch = line.match(/#EXTINF:([0-9.]+)/);
        if (durationMatch) {
          currentDuration = parseFloat(durationMatch[1]);
        }
        continue;
      }

      if (line.startsWith("#")) {
        continue;
      }

      const segment = {
        url: this.resolveAuthenticatedUrl(line, baseUrl),
        duration: currentDuration || 0,
      };

      if (forceAudio) {
        audioSegments.push(segment);
      } else {
        segments.push(segment);
      }
      totalDuration += currentDuration || 0;
      currentDuration = 0;
    }

    if (initSegmentUrl) {
      const initSegment = { url: initSegmentUrl, duration: 0, isInit: true };
      if (forceAudio) {
        audioSegments.unshift(initSegment);
      } else {
        segments.unshift(initSegment);
      }
    }

    return { segments, audioSegments, totalDuration };
  }

  async downloadSegmentWithRetry(segment, tabId, downloadId, prefix, attempt = 0) {
    const maxRetries = 3;
    const retryDelays = [1000, 2000, 4000];
    const startedAt = Date.now();

    try {
      if (this.isDownloadCancelled()) {
        throw new Error("Download cancelled by user");
      }

      let segmentPayload;
      let payloadSize = 0;
      try {
        segmentPayload = await this.backgroundFetchBlob(segment.url);
        payloadSize = segmentPayload?.size || 0;
      } catch (backgroundError) {
        console.warn(
          `Background fetch failed for segment ${segment.index}. Falling back to proxy: ${backgroundError?.message || backgroundError}`
        );
        const response = await this.makeProxiedRequest(
          tabId,
          segment.url,
          { method: "GET" },
          "binary"
        );
        if (!response?.success) {
          throw new Error(
            `Segment ${segment.index} failed via proxy: ${response?.status || "Unknown"} - ${response?.error || response?.statusText}`
          );
        }

        const bytes = this.extractProxyBytes(response);
        payloadSize = bytes?.byteLength || bytes?.length || 0;
        segmentPayload = new Blob([bytes]);
      }

      if (!segmentPayload) {
        throw new Error(
          `Invalid segment payload for segment ${segment.index}`
        );
      }

      const segmentKey = `${prefix}_${downloadId}_${segment.index}`;
      await this.utils.set(segmentKey, segmentPayload);

      const elapsedMs = Date.now() - startedAt;
      if (segment.index % 10 === 0 || attempt > 0) {
        const speedKbps = elapsedMs > 0 ? (payloadSize / 1024) / (elapsedMs / 1000) : 0;
        console.log(
          `✅ ${segment.type} segment ${segment.index} downloaded (${payloadSize} bytes, ${speedKbps.toFixed(1)} KB/s)${attempt > 0 ? ` after ${attempt} retries` : ""}`
        );
      }

      segmentPayload = null;
      return { success: true, size: payloadSize, duration: elapsedMs };
    } catch (error) {
      if (attempt < maxRetries) {
        console.log(
          `🔄 Retrying segment ${segment.index}, attempt ${attempt + 1}/${maxRetries + 1} (${error.message})`
        );
        await new Promise((resolve) => setTimeout(resolve, retryDelays[attempt]));
        return this.downloadSegmentWithRetry(segment, tabId, downloadId, prefix, attempt + 1);
      }
      throw error;
    }
  }

  async downloadAllSegmentsViaProxy(
    downloadId,
    segments,
    audioSegments,
    fileName,
    totalDuration,
    tabId,
    processingOptions = {}
  ) {
    const prefix = "circle_segment";
    const totalSegments = segments.length + audioSegments.length;
    const allSegments = [
      ...segments.map((segment, index) => ({ ...segment, index, type: "video", originalIndex: index })),
      ...audioSegments.map((segment, index) => ({
        ...segment,
        index: segments.length + index,
        type: "audio",
        originalIndex: index,
      })),
    ];

    const maxConcurrency = 8;
    let completedSegments = 0;
    let cursor = 0;
    const startedAt = Date.now();

    const worker = async () => {
      while (true) {
        const currentIndex = cursor++;
        if (currentIndex >= allSegments.length) {
          return;
        }

        const segment = allSegments[currentIndex];
        await this.downloadSegmentWithRetry(segment, tabId, downloadId, prefix);
        completedSegments += 1;

        if (this.isDownloadCancelled()) {
          throw new Error("Download cancelled by user");
        }

        const progress = (completedSegments / totalSegments) * 80;
        if (completedSegments % 20 === 0 || completedSegments === totalSegments) {
          const avgSpeedKbps =
            completedSegments > 0 ? (completedSegments * 50) / ((Date.now() - startedAt) / 1000) : 0;
          this.utils.sendProgressToPopup(
            Math.min(progress, 80),
            `Downloaded ${completedSegments}/${totalSegments} segments`,
            `${avgSpeedKbps.toFixed(1)} KB/s avg`,
            downloadId
          );
        }
      }
    };

    const poolSize = Math.min(maxConcurrency, allSegments.length);
    await Promise.all(new Array(poolSize).fill(0).map(() => worker()));

    this.utils.sendProgressToPopup(85, "Processing segments...", "", downloadId);
    await this.processSegmentsInOffscreen(
      downloadId,
      fileName,
      totalSegments,
      totalDuration,
      segments.length,
      audioSegments.length,
      prefix,
      processingOptions
    );
  }

  async processSegmentsInOffscreen(
    downloadId,
    fileName,
    totalSegments,
    totalDuration,
    videoCount,
    audioCount,
    storagePrefix,
    options = {}
  ) {
    const normalizeName = (value) =>
      String(value || "")
        .toLowerCase()
        .replace(/\.[a-z0-9]+$/i, "")
        .replace(/[_-](video|audio)$/i, "")
        .trim();

    const matchesCompletionNotification = (message) => {
      if (!message || message.type !== "DOWNLOAD_COMPLETE_NOTIFICATION") {
        return false;
      }
      if (message.downloadId && message.downloadId === downloadId) {
        return true;
      }
      const expected = normalizeName(fileName);
      const notified = normalizeName(message.fileName);
      return !!expected && !!notified && expected === notified;
    };

    const segmentsKey = `${storagePrefix}_${downloadId}`;

    await this.utils.queueOffscreenProcessing(async () => {
      const response = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          chrome.runtime.onMessage.removeListener(responseListener);
          reject(new Error("Offscreen processing timeout"));
        }, 300000);

        const responseListener = (message) => {
          if (!message || typeof message !== "object") {
            return;
          }
          if (message.type === "MERGE_SEGMENTS_RESPONSE" && message.requestId === downloadId) {
            clearTimeout(timeout);
            chrome.runtime.onMessage.removeListener(responseListener);
            if (message.success) {
              resolve(message);
            } else {
              reject(new Error(message.error?.message || "Offscreen processing failed"));
            }
            return;
          }
          if (matchesCompletionNotification(message)) {
            clearTimeout(timeout);
            chrome.runtime.onMessage.removeListener(responseListener);
            resolve({ success: true, viaNotification: true, requestId: downloadId });
          }
        };

        chrome.runtime.onMessage.addListener(responseListener);
        chrome.runtime.sendMessage(
          audioCount > 0
            ? {
                type: "MERGE_SEPARATE_AV_FASTSTREAM",
                requestId: downloadId,
                segmentsKey,
                fileName,
                totalSegments,
                videoCount,
                audioCount,
                totalDuration,
                isDashStream: false,
                streamFormat: options.streamFormat || "ts",
                sourceUrl: options.sourceUrl || null,
                manifestContent: options.manifestContent || null,
              }
            : {
                type: "MERGE_SEGMENTS_FASTSTREAM",
                requestId: downloadId,
                segmentsKey,
                fileName,
                totalSegments,
                totalDuration,
                streamFormat: options.streamFormat || "ts",
                sourceUrl: options.sourceUrl || null,
                manifestContent: options.manifestContent || null,
              }
        );
      });

      if (!response?.success) {
        throw new Error("Offscreen segments processing failed");
      }

      this.utils.sendProgressToPopup(100, "Download complete! Check your downloads folder.", "", downloadId);
      chrome.runtime.sendMessage({
        type: "DOWNLOAD_COMPLETE_NOTIFICATION",
        fileName,
        downloadId,
      });
    });
  }

  async backgroundFetchText(url) {
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      mode: "cors",
      cache: "no-cache",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.text();
  }

  async backgroundFetchArrayBuffer(url) {
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      mode: "cors",
      cache: "no-cache",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.arrayBuffer();
  }

  async backgroundFetchBlob(url) {
    const response = await fetch(url, {
      method: "GET",
      credentials: "omit",
      mode: "cors",
      cache: "no-cache",
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return await response.blob();
  }

  /**
   * Download a Circle video with progress tracking
   * @param {Object} videoInfo - Video information 
   * @param {string|number|null} downloadIdOrTabId - Download ID (string) or pinned tabId (number)
   * @param {number|null} pinnedTabId - Optional pinned tabId override
   */
  async downloadVideo(videoInfo, downloadIdOrTabId = null, pinnedTabId = null) {
    console.log(`🔵 Starting background Circle download for: "${videoInfo.title}"`);

    const explicitDownloadId = typeof downloadIdOrTabId === "string" ? downloadIdOrTabId : null;
    const tabIdFromSecondArg = typeof downloadIdOrTabId === "number" ? downloadIdOrTabId : null;
    const targetTabId =
      typeof pinnedTabId === "number" ? pinnedTabId : tabIdFromSecondArg;

    // Use provided downloadId or get from utils (queue system should always provide this now)
    const actualDownloadId = explicitDownloadId || this.utils.currentDownloadId;
    if (!actualDownloadId) {
      throw new Error('No download ID available - queue system error');
    }
    console.log(`🔵 Using download ID: ${actualDownloadId}`);

    const globalState = this.utils.getGlobalState();
    this.utils.setGlobalState({
      activeDownloads: globalState.activeDownloads + 1,
    });

    try {
      const fileName = this.utils.sanitizeFileName(videoInfo.title) + ".mp4";
      const hasUsableCircleSource = (info) => {
        if (!info || typeof info !== "object") return false;
        return !!(
          (typeof info.downloadUrl === "string" && info.downloadUrl) ||
          (typeof info.src === "string" && info.src) ||
          (typeof info.url === "string" &&
            (info.url.includes(".m3u8") || info.url.includes(".mp4")))
        );
      };
      const normalizeCircleInfo = (info) => {
        if (!info || typeof info !== "object") return null;
        const normalized = { ...info };
        if (!normalized.src && typeof normalized.url === "string" && /(\.m3u8|\.mp4)/i.test(normalized.url)) {
          normalized.src = normalized.url;
        }
        if (!normalized.platform) {
          normalized.platform = "Circle";
        }
        return normalized;
      };

      // Prefer pinned tabId from popup so queued downloads don't accidentally
      // target a different active tab when the queue starts later.
      let tabId = null;
      let activeTabUrl = "";
      if (typeof targetTabId === "number") {
        try {
          const pinned = await chrome.tabs.get(targetTabId);
          if (pinned?.id) {
            tabId = pinned.id;
            activeTabUrl = pinned?.url || "";
          }
        } catch (_) {}
      }
      if (typeof tabId !== "number") {
        const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (!tab?.id) throw new Error("No active tab found to extract video info.");
        tabId = tab.id;
        activeTabUrl = tab?.url || "";
      }

      this.utils.sendProgressToPopup(0, "Extracting Circle video information...", "", actualDownloadId);

      let circleVideoInfo = null;

      // Prefer detector payload from popup/background queue if it already contains real sources.
      if (hasUsableCircleSource(videoInfo)) {
        circleVideoInfo = normalizeCircleInfo(videoInfo);
        console.log("✅ Using Circle video info provided by detector payload");
      }

      // If payload is weak/missing, ask content script.
      if (!hasUsableCircleSource(circleVideoInfo)) {
        const response = await this.sendMessageWithRecovery(tabId, {
          action: "findCircleNativeVideo",
          videoInfo: videoInfo,
        });
        if (response && response.success && response.embedInfo) {
          circleVideoInfo = normalizeCircleInfo(response.embedInfo);
          console.log("✅ Found Circle video info via live content extraction");
        } else {
          console.warn(
            "⚠️ Live Circle extraction failed, trying cached detector payload:",
            response?.error || "unknown"
          );
        }
      }

      // Final fallback: cached detector payload captured by background.
      if (!hasUsableCircleSource(circleVideoInfo) && typeof this.utils?.getCachedDetectedVideo === "function") {
        const cachedVideo = await this.utils.getCachedDetectedVideo({
          tabId,
          currentUrl: activeTabUrl,
          platform: "Circle",
        });
        if (hasUsableCircleSource(cachedVideo)) {
          circleVideoInfo = normalizeCircleInfo(cachedVideo);
          console.log("✅ Using cached Circle detector payload for download");
        }
      }

      if (!hasUsableCircleSource(circleVideoInfo)) {
        throw new Error("Failed to extract Circle video information.");
      }

      console.log('✅ Found Circle video info:', {
        title: circleVideoInfo.title,
        source: circleVideoInfo.source,
        hasDownloadUrl: !!circleVideoInfo.downloadUrl,
        srcHost: circleVideoInfo.src ? hostForLog(circleVideoInfo.src) : null,
        isHLS: !!circleVideoInfo.isHLS,
      });

      const qualityPreference = await this.getQualityPreference();
      const qualityLimited = qualityPreference !== DEFAULT_VIDEO_QUALITY;
      const srcIsHls =
        typeof circleVideoInfo.src === "string" &&
        !!circleVideoInfo.src &&
        (circleVideoInfo.isHLS || circleVideoInfo.src.includes(".m3u8"));
      const hlsCandidate = srcIsHls
        ? circleVideoInfo.src
        : isHlsUrl(circleVideoInfo.downloadUrl)
          ? circleVideoInfo.downloadUrl
          : null;
      console.log(`🎚️ Circle quality setting: ${describeQualityPreference(qualityPreference)}`);

      if (qualityLimited && hlsCandidate) {
        // Circle's downloadurl is a single file (often the original upload). With a quality
        // limit, use the HLS ladder instead so a lower rendition can be chosen.
        const directFallback =
          [circleVideoInfo.downloadUrl, circleVideoInfo.src].find(
            (value) => typeof value === "string" && value && !isHlsUrl(value) && !value.includes(".m3u8")
          ) || null;
        console.log('📺 Quality limit set; processing HLS stream from Circle');
        try {
          await this.downloadHLSVideo(hlsCandidate, fileName, tabId, actualDownloadId, qualityPreference);
        } catch (hlsError) {
          if (!directFallback || String(hlsError?.message || "").includes("cancelled by user")) {
            throw hlsError;
          }
          console.warn(
            `⚠️ Quality-limited HLS download failed (${hlsError?.message || hlsError}); falling back to the single available file`
          );
          this.utils.sendProgressToPopup(
            2,
            "Chosen quality unavailable; downloading the original file...",
            "",
            actualDownloadId
          );
          await this.downloadDirectVideo(directFallback, fileName, tabId, actualDownloadId);
        }
      } else if (circleVideoInfo.downloadUrl) {
        console.log('🎯 Using direct download URL from Circle media-theme');
        if (qualityLimited) {
          console.log("ℹ️ Only one quality is available for this Circle video; downloading it unchanged");
        }
        await this.downloadDirectVideo(circleVideoInfo.downloadUrl, fileName, tabId, actualDownloadId);
      } else if (circleVideoInfo.isHLS || circleVideoInfo.src?.includes('.m3u8')) {
        console.log('📺 Processing HLS stream from Circle');
        await this.downloadHLSVideo(circleVideoInfo.src, fileName, tabId, actualDownloadId, qualityPreference);
      } else if (circleVideoInfo.src) {
        console.log('🎬 Processing direct video URL from Circle');
        await this.downloadDirectVideo(circleVideoInfo.src, fileName, tabId, actualDownloadId);
      } else {
        throw new Error('No downloadable video source found in Circle video info');
      }
      
    } catch (error) {
      console.error("❌ Circle background download failed:", error);
      
      // Check if this was a cancellation rather than an actual error
      if (error.message.includes('cancelled by user')) {
        console.log('🚫 Download was cancelled, sending cancellation notification');
        this.utils.sendDownloadCancelled('Circle download cancelled');
      } else {
        this.utils.sendDownloadError(`Circle Download Failed: ${error.message}`);
      }
      
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({
        activeDownloads: Math.max(0, globalState.activeDownloads - 1),
      });
      throw error;
    }
  }

  /**
   * Download a direct video file (MP4 or other direct formats)
   * @param {string} videoUrl - Direct video URL
   * @param {string} fileName - Output filename
   * @param {number} tabId - Active tab ID for content script communication
   * @param {string} downloadId - Download ID for tracking
   */
  async downloadDirectVideo(videoUrl, fileName, tabId, downloadId) {
    console.log(`🎯 Downloading direct Circle video from ${hostForLog(videoUrl)}`);
    // Use a small phase percentage so real byte-based progress from
    // chrome.downloads can take over smoothly without a big jump.
    this.utils.sendProgressToPopup(2, "Starting direct video download...", "", downloadId);
    try {
      // First attempt: leverage existing generic downloadFile utility (handles chrome.downloads + fetch fallback)
      await this.utils.downloadFile(videoUrl, fileName, downloadId);
      this.utils.sendProgressToPopup(100, "Download complete!", "", downloadId);
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
    } catch (primaryError) {
      console.warn("⚠️ Primary direct download failed, trying authenticated proxy path:", primaryError?.message || primaryError);
      try {
        this.utils.sendProgressToPopup(30, "Fetching via authenticated proxy...", "", downloadId);
        const response = await this.makeProxiedRequest(
          tabId,
          videoUrl,
          { method: 'GET' },
          "binary"
        );
        if (!response || !response.success) {
          throw new Error(response?.error || 'Proxy fetch failed');
        }
        this.utils.sendProgressToPopup(55, "Processing video data...", "", downloadId);
        const videoBytes = this.extractProxyBytes(response);
        const videoBlob = new Blob([videoBytes], { type: 'video/mp4' });

        // Fallback creation function (service worker may not have createObjectURL)
        const blobToDataUrl = async (blob) => {
          const arrayBuffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(arrayBuffer);
            let binary = '';
            for (let i = 0; i < bytes.length; i++) {
              binary += String.fromCharCode(bytes[i]);
            }
            const base64 = btoa(binary);
            return `data:video/mp4;base64,${base64}`;
        };

        let downloadUrl = null;
        if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
          try { downloadUrl = URL.createObjectURL(videoBlob); } catch (_) { downloadUrl = null; }
        }
        if (!downloadUrl) {
          this.utils.sendProgressToPopup(70, "Encoding video (fallback)...", "", downloadId);
          downloadUrl = await blobToDataUrl(videoBlob);
        }
        this.utils.sendProgressToPopup(90, "Starting file download...", "", downloadId);
        await chrome.downloads.download({ url: downloadUrl, filename: fileName, saveAs: false });
        this.utils.sendProgressToPopup(100, "Download complete!", "", downloadId);
        if (downloadUrl.startsWith('blob:')) {
          setTimeout(() => { try { URL.revokeObjectURL(downloadUrl); } catch(_){} }, 60000);
        }
        const globalState = this.utils.getGlobalState();
        this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
      } catch (fallbackError) {
        console.error('❌ Circle direct download failed (all strategies):', fallbackError);
        throw fallbackError;
      }
    }
  }

  /**
   * Download an HLS video stream by processing segments
   * @param {string} hlsUrl - HLS playlist URL
   * @param {string} fileName - Output filename
   * @param {number} tabId - Active tab ID for content script communication
   * @param {string} downloadId - Download ID for tracking
   */
  async downloadHLSVideo(hlsUrl, fileName, tabId, downloadId, qualityPreference = DEFAULT_VIDEO_QUALITY) {
    console.log(`📺 Downloading Circle HLS video from ${hostForLog(hlsUrl)}`);
    
    this.utils.sendProgressToPopup(5, "Fetching HLS manifest...", "", downloadId);

    try {
      // Fetch the HLS manifest first
      let manifestText;
      try {
        manifestText = await this.backgroundFetchText(hlsUrl);
      } catch (backgroundError) {
        console.warn(
          `Background Circle manifest fetch failed. Falling back to proxy: ${backgroundError?.message || backgroundError}`
        );
        const manifestResponse = await this.makeProxiedRequest(
          tabId,
          hlsUrl,
          { method: 'GET' },
          "text"
        );

        if (!manifestResponse || !manifestResponse.success) {
          throw new Error(`Failed to fetch HLS manifest: ${manifestResponse?.error || 'Unknown error'}`);
        }

        let proxiedManifestText = this.extractProxyText(manifestResponse);
        manifestText = proxiedManifestText;
      }
      console.log("✅ HLS manifest fetched successfully");

      this.utils.sendProgressToPopup(10, "Parsing HLS manifest...", "", downloadId);

      if (!manifestText.startsWith("#EXTM3U")) {
        try {
          manifestText = atob(manifestText);
        } catch (_) {}
      }

      {
        let segments = [];
        let audioSegments = [];
        let totalDuration = 0;
        let processingOptions = {
          manifestContent: manifestText,
          streamFormat: /#EXT-X-MAP:/.test(manifestText) ? "fmp4" : "ts",
          sourceUrl: hlsUrl,
        };

        try {
          const parsed = this.parseM3U8Manifest(manifestText, hlsUrl);
          segments = parsed.segments;
          audioSegments = parsed.audioSegments;
          totalDuration = parsed.totalDuration;
        } catch (error) {
          if (error.message !== "MASTER_PLAYLIST_DETECTED") {
            throw error;
          }

          console.log("Master playlist detected for Circle, selecting stream for quality setting...");
          const selection = this.extractBestStreamFromMaster(manifestText, hlsUrl, qualityPreference);
          const { videoUrl: bestStreamUrl, audioUrl: bestAudioUrl } = selection;
          const selectedLabel = selection.height
            ? `${selection.height}p`
            : `${Math.round((selection.bandwidth || 0) / 1000)} kbps`;
          console.log(
            `🎚️ Selected ${selectedLabel} of ${selection.variantCount} variants (${describeQualityPreference(selection.qualityPreference)}, ${selection.selectionReason})${bestAudioUrl ? " with separate audio" : ""}`
          );
          this.utils.sendProgressToPopup(
            12,
            `Selected ${selectedLabel} stream (${describeQualityPreference(selection.qualityPreference)})`,
            "",
            downloadId
          );

          let streamManifestText;
          try {
            streamManifestText = await this.backgroundFetchText(bestStreamUrl);
          } catch (backgroundError) {
            console.warn(
              `Background Circle stream manifest fetch failed. Falling back to proxy: ${backgroundError?.message || backgroundError}`
            );
            const streamManifestResponse = await this.makeProxiedRequest(
              tabId,
              bestStreamUrl,
              { method: "GET" },
              "text"
            );
            if (!streamManifestResponse?.success) {
              throw new Error(
                `Failed to fetch Circle stream manifest: ${streamManifestResponse?.error || streamManifestResponse?.statusText || "Unknown error"}`
              );
            }
            streamManifestText = this.extractProxyText(streamManifestResponse);
          }
          if (!streamManifestText.startsWith("#EXTM3U")) {
            try {
              streamManifestText = atob(streamManifestText);
            } catch (_) {}
          }

          const parsedVideo = this.parseM3U8Manifest(streamManifestText, bestStreamUrl);
          segments = parsedVideo.segments;
          totalDuration = parsedVideo.totalDuration;
          audioSegments = [];

          if (bestAudioUrl) {
            let audioManifestText = "";
            try {
              audioManifestText = await this.backgroundFetchText(bestAudioUrl);
            } catch (backgroundError) {
              console.warn(
                `Background Circle audio manifest fetch failed. Falling back to proxy: ${backgroundError?.message || backgroundError}`
              );
              const audioManifestResponse = await this.makeProxiedRequest(
                tabId,
                bestAudioUrl,
                { method: "GET" },
                "text"
              );
              if (audioManifestResponse?.success) {
                audioManifestText = this.extractProxyText(audioManifestResponse);
              }
            }
            if (audioManifestText) {
              if (!audioManifestText.startsWith("#EXTM3U")) {
                try {
                  audioManifestText = atob(audioManifestText);
                } catch (_) {}
              }
              const parsedAudio = this.parseM3U8Manifest(audioManifestText, bestAudioUrl, {
                forceAudio: true,
              });
              audioSegments = parsedAudio.audioSegments;
            }
          }

          processingOptions = {
            manifestContent: streamManifestText,
            streamFormat: /#EXT-X-MAP:/.test(streamManifestText) ? "fmp4" : "ts",
            sourceUrl: bestStreamUrl,
          };
        }

        const totalSegments = segments.length + audioSegments.length;
        if (!totalSegments) {
          throw new Error("No media segments found in Circle HLS manifest");
        }

        console.log(`Found ${segments.length} video segments and ${audioSegments.length} audio segments`);
        this.utils.sendProgressToPopup(15, `Found ${totalSegments} segments, downloading...`, "", downloadId);

        await this.downloadAllSegmentsViaProxy(
          downloadId,
          segments,
          audioSegments,
          fileName,
          totalDuration,
          tabId,
          processingOptions
        );

        const globalState = this.utils.getGlobalState();
        this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
        return;
      }

      // Parse segment URLs from manifest
      const segmentLines = manifestText.split('\n').filter(line => 
        line && !line.startsWith('#') && line.trim().length > 0
      );
      
      if (segmentLines.length === 0) {
        throw new Error("No video segments found in HLS manifest");
      }

      console.log(`📊 Found ${segmentLines.length} video segments`);
      const totalSegments = segmentLines.length;

      this.utils.sendProgressToPopup(15, `Found ${totalSegments} segments, downloading...`, "", downloadId);

      // Download all segments
      const segments = [];
      let completedSegments = 0;

      for (let i = 0; i < segmentLines.length; i++) {
        // Check for cancellation
        if (this.isDownloadCancelled()) {
          throw new Error('Download cancelled by user');
        }

        const segmentUrl = segmentLines[i];
        
        // Make segment URL absolute if needed
        const fullSegmentUrl = segmentUrl.startsWith('http') ? 
          segmentUrl : 
          new URL(segmentUrl, hlsUrl).href;

        console.log(`📥 Downloading segment ${i + 1}/${totalSegments}: ${fullSegmentUrl.substring(0, 100)}...`);

        const segmentResponse = await this.makeProxiedRequest(
          tabId,
          fullSegmentUrl,
          { method: 'GET' },
          "binary"
        );

        if (!segmentResponse || !segmentResponse.success) {
          throw new Error(`Failed to download segment ${i + 1}: ${segmentResponse?.error || 'Unknown error'}`);
        }

        const segmentBytes = this.extractProxyBytes(segmentResponse);
        segments.push(segmentBytes);
        completedSegments++;
        
        const progress = 15 + Math.round((completedSegments / totalSegments) * 70); // 15-85% range
        this.utils.sendProgressToPopup(
          progress, 
          `Downloaded ${completedSegments}/${totalSegments} segments`, 
          "", 
          downloadId
        );
      }

      this.utils.sendProgressToPopup(90, "Combining video segments...", "", downloadId);

      // Combine all segments into one file
      const totalLength = segments.reduce((sum, segment) => sum + segment.length, 0);
      const combinedVideo = new Uint8Array(totalLength);
      let offset = 0;
      
      for (const segment of segments) {
        combinedVideo.set(segment, offset);
        offset += segment.length;
      }

      console.log(`📁 Combined video file size: ${(combinedVideo.length / 1024 / 1024).toFixed(2)} MB`);

      // Create blob and trigger download with fallback that doesn't rely on object URLs existing in SW
      const videoBlob = new Blob([combinedVideo], { type: 'video/mp4' });
      const blobToDataUrl = async (blob) => {
        const arrayBuffer = await blob.arrayBuffer();
        const bytes = new Uint8Array(arrayBuffer);
        let binary = '';
        for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
        return `data:video/mp4;base64,${btoa(binary)}`;
      };
      let downloadUrl = null;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        try { downloadUrl = URL.createObjectURL(videoBlob); } catch(_) { downloadUrl = null; }
      }
      if (!downloadUrl) {
        this.utils.sendProgressToPopup(92, "Encoding combined video (fallback)...", "", downloadId);
        downloadUrl = await blobToDataUrl(videoBlob);
      }
      this.utils.sendProgressToPopup(95, "Starting file download...", "", downloadId);
      await chrome.downloads.download({ url: downloadUrl, filename: fileName, saveAs: false });
      this.utils.sendProgressToPopup(100, "Download completed!", "", downloadId);
      if (downloadUrl.startsWith('blob:')) {
        setTimeout(() => { try { URL.revokeObjectURL(downloadUrl); } catch(_){} }, 60000);
      }
      const globalState = this.utils.getGlobalState();
      this.utils.setGlobalState({ activeDownloads: Math.max(0, globalState.activeDownloads - 1) });
    } catch (error) {
      console.error("❌ Circle HLS download failed:", error);
      throw error;
    }
  }

  /**
   * Find Circle video embed on current page
   * @param {number} tabId - Tab ID to search in
   * @returns {Promise<Object|null>} Video information or null
   */
  async findEmbed(request, sender, sendResponse) {
    try {
      console.log("🔍 Searching for Circle video embed...");

      let targetTabId = null;
      // Prefer explicit tabId from request
      if (request && typeof request.tabId === 'number') {
        targetTabId = request.tabId;
      } else if (sender && sender.tab && typeof sender.tab.id === 'number') {
        targetTabId = sender.tab.id;
      } else {
        // Fallback: active tab in current window
        const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
        if (tabs && tabs[0]) targetTabId = tabs[0].id;
      }

      if (typeof targetTabId !== 'number') {
        console.warn('⚠️ No tabId available for Circle findEmbed');
        sendResponse?.({ success: false, error: 'No tabId available' });
        return;
      }

      const response = await this.sendMessageWithRecovery(targetTabId, {
        action: "findCircleNativeVideo",
      });
      if (response && response.success && response.embedInfo) {
        console.log('✅ Found Circle video:', response.embedInfo);
        sendResponse?.({ success: true, embedInfo: response.embedInfo });
        return;
      }

      // Fallback: use latest detected payload cached by background from content script events.
      const tab = await chrome.tabs.get(targetTabId).catch(() => null);
      const cachedDetectedVideo =
        typeof this.utils?.getCachedDetectedVideo === "function"
          ? await this.utils.getCachedDetectedVideo({
              tabId: targetTabId,
              currentUrl: tab?.url || "",
              platform: "Circle",
            })
          : null;
      if (cachedDetectedVideo) {
        console.log("✅ Using cached Circle video from background detection stream:", cachedDetectedVideo);
        sendResponse?.({ success: true, embedInfo: cachedDetectedVideo, videoInfo: cachedDetectedVideo });
        return;
      }

      console.log('❌ No Circle video found');
      sendResponse?.({ success: false, error: 'No Circle video found' });
    } catch (error) {
      console.error('❌ Error finding Circle embed:', error);
      sendResponse?.({ success: false, error: error?.message || String(error) });
    }
  }

  /**
   * Extract video information from Circle page
   * @param {string} videoUrl - Circle video page URL
   * @returns {Promise<Object|null>} Video information or null
   */
  async extractVideoInfo(videoUrlOrRequest, sender, sendResponse) {
    try {
      const isRequestObject =
        !!videoUrlOrRequest &&
        typeof videoUrlOrRequest === "object" &&
        !Array.isArray(videoUrlOrRequest);
      const videoUrl =
        typeof videoUrlOrRequest === "string"
          ? videoUrlOrRequest
          : videoUrlOrRequest?.url;
      const explicitTabId =
        isRequestObject && typeof videoUrlOrRequest.tabId === "number"
          ? videoUrlOrRequest.tabId
          : null;

      console.log("🔍 Extracting Circle video info from URL:", videoUrl);

      const candidateTabIds = [];
      const seenTabIds = new Set();
      const pushTabId = (id) => {
        if (typeof id !== "number" || seenTabIds.has(id)) return;
        seenTabIds.add(id);
        candidateTabIds.push(id);
      };

      pushTabId(explicitTabId);
      pushTabId(sender?.tab?.id);

      const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      pushTabId(activeTab?.id);

      if (typeof videoUrl === "string" && videoUrl) {
        try {
          const { hostname } = new URL(videoUrl);
          const hostTabs = await chrome.tabs.query({ url: `*://${hostname}/*` });
          for (const tab of hostTabs) {
            pushTabId(tab?.id);
          }
        } catch (_) {}
      }

      if (candidateTabIds.length === 0) {
        const allTabs = await chrome.tabs.query({});
        for (const tab of allTabs) {
          if (typeof tab?.url === "string" && /^https?:/i.test(tab.url)) {
            pushTabId(tab.id);
          }
        }
      }

      for (const tabId of candidateTabIds) {
        const response = await this.sendMessageWithRecovery(tabId, {
          action: "findCircleNativeVideo",
        });

        if (response && response.success && response.embedInfo) {
          console.log("✅ Found Circle video info:", response.embedInfo);
          sendResponse?.({
            success: true,
            embedInfo: response.embedInfo,
            videoInfo: response.embedInfo,
          });
          return response.embedInfo;
        }

        const tab = await chrome.tabs.get(tabId).catch(() => null);
        const cachedDetectedVideo =
          typeof this.utils?.getCachedDetectedVideo === "function"
            ? await this.utils.getCachedDetectedVideo({
                tabId,
                currentUrl: tab?.url || "",
                platform: "Circle",
              })
            : null;
        if (cachedDetectedVideo) {
          console.log("✅ Found cached Circle video info:", cachedDetectedVideo);
          sendResponse?.({
            success: true,
            embedInfo: cachedDetectedVideo,
            videoInfo: cachedDetectedVideo,
          });
          return cachedDetectedVideo;
        }
      }

      console.log("❌ No Circle video found in any open tabs");
      sendResponse?.({ success: false, error: "No Circle video found in any open tabs" });
      return null;
    } catch (error) {
      console.error("❌ Error extracting Circle video info:", error);
      sendResponse?.({ success: false, error: error?.message || String(error) });
      return null;
    }
  }

  /**
   * Get all Circle videos on current page
   * @param {number} tabId - Tab ID to search in
   * @returns {Promise<Array>} Array of video information objects
   */
  async getAllVideos(requestOrTabId, sender, sendResponse) {
    try {
      console.log("🔍 Getting all Circle videos...");
      let targetTabId = null;
      if (typeof requestOrTabId === "number") {
        targetTabId = requestOrTabId;
      } else if (requestOrTabId && typeof requestOrTabId.tabId === "number") {
        targetTabId = requestOrTabId.tabId;
      } else if (sender?.tab?.id != null) {
        targetTabId = sender.tab.id;
      } else {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        targetTabId = activeTab?.id;
      }

      if (typeof targetTabId !== "number") {
        const error = "No tabId available for getAllCircleVideos";
        console.warn(`⚠️ ${error}`);
        sendResponse?.({ success: false, error, videos: [] });
        return [];
      }

      const response = await this.sendMessageWithRecovery(targetTabId, {
        action: "getAllCircleVideos",
      });

      if (response && Array.isArray(response)) {
        console.log(`✅ Found ${response.length} Circle videos`);
        sendResponse?.({ success: true, videos: response });
        return response;
      }

      console.log("❌ No Circle videos found");
      sendResponse?.({ success: true, videos: [] });
      return [];
    } catch (error) {
      console.error("❌ Error getting all Circle videos:", error);
      sendResponse?.({ success: false, error: error?.message || String(error), videos: [] });
      return [];
    }
  }
}
