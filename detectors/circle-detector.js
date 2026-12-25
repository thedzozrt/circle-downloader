/**
 * Circle Video Detector
 * 
 * Detects Circle videos and extracts their information for downloading.
 * Circle uses custom media elements with HLS streaming.
 * Handles shadow DOM elements that Circle uses for video players.
 */

/**
 * Traverse shadow DOM to find elements
 * @param {Element} root - Root element to start traversal
 * @param {string} selector - CSS selector to find
 * @returns {Array} Array of found elements
 */
function traverseShadowDOM(root, selector) {
  const found = [];
  
  function traverse(element) {
    // Check current element
    if (element.matches && element.matches(selector)) {
      found.push(element);
    }
    
    // Check direct children
    const directMatches = element.querySelectorAll(selector);
    found.push(...directMatches);
    
    // Check shadow roots
    if (element.shadowRoot) {
      const shadowMatches = element.shadowRoot.querySelectorAll(selector);
      found.push(...shadowMatches);
      
      // Recursively traverse shadow DOM children
      const shadowChildren = element.shadowRoot.querySelectorAll('*');
      for (const child of shadowChildren) {
        if (child.shadowRoot) {
          traverse(child);
        }
      }
    }
    
    // Traverse child elements that might have shadow roots
    const children = element.querySelectorAll('*');
    for (const child of children) {
      if (child.shadowRoot) {
        traverse(child);
      }
    }
  }
  
  traverse(root);
  return found;
}

/**
 * Find all video elements including those in shadow DOM
 * @returns {Array} Array of video elements
 */
function findAllVideoElements() {
  const videos = [];
  
  // Regular video elements
  videos.push(...document.querySelectorAll('video'));
  
  // Video elements in shadow DOM
  const shadowHosts = document.querySelectorAll('*');
  for (const host of shadowHosts) {
    if (host.shadowRoot) {
      videos.push(...traverseShadowDOM(host, 'video'));
    }
  }
  
  return videos;
}

function isLikelyCircleLessonRoute() {
  try {
    const path = window.location.pathname || '';
    return /^\/c\/[^/]+\/sections\/[^/]+\/lessons\/[^/?#]+/i.test(path);
  } catch (_) {
    return false;
  }
}

function isLikelyCircleMediaUrl(url) {
  if (!url || typeof url !== 'string') return false;
  return /\.(m3u8|mp4|m4v|webm)(?:$|[?#])/i.test(url) || /manifest\.m3u8(?:$|[?#])/i.test(url);
}

/**
 * Determine if current page is a Circle-powered community (supports white-label domains)
 * Heuristics:
 *  1. Direct domain match to circle.so / circle.com
 *  2. Presence of player custom elements (media-theme / hls-video) PLUS Circle CDN asset references
 *  3. HTML contains circle CDN references AND player elements
 */
export function isCircleDomain() {
  try {
    const hostname = window.location.hostname;
    let reasons = [];
    let isCircle = false;

    if (hostname === 'circle.so' || hostname.endsWith('.circle.so') || hostname === 'circle.com' || hostname.endsWith('.circle.com')) {
      isCircle = true;
      reasons.push('matched circle apex/managed domain');
    }

    if (!isCircle && isLikelyCircleLessonRoute()) {
      isCircle = true;
      reasons.push('matched Circle lesson route pattern');
    }

    const hasPlayerEl = !!document.querySelector('media-theme,hls-video');
    // Quick asset probe (avoid scanning whole DOM until needed)
    const hasAssetRef = Array.from(document.querySelectorAll('script[src],link[href],img[src],source[src]')).some(el => {
      const u = el.src || el.href || '';
      return /cdn-media\.circle\.so|assets-v2\.circle\.so/.test(u);
    });

    if (!isCircle && hasPlayerEl && hasAssetRef) {
      isCircle = true;
      reasons.push('player elements + circle CDN asset references');
    }

    if (!isCircle && hasPlayerEl) {
      // 1) Attribute scan on media-theme / hls-video elements (cheap targeted)
      const candidateEls = Array.from(document.querySelectorAll('media-theme,hls-video'));
      const attrHit = candidateEls.some(el => {
        return Array.from(el.attributes).some(a => /playbacksrc|src|downloadurl|poster/i.test(a.name) && /circle\.so/.test(a.value));
      });
      if (attrHit) {
        isCircle = true;
        reasons.push('player element attribute (src/playbacksrc/downloadurl/poster) contains circle CDN');
      }

      // 2) Shadow DOM dive: look for <source> tags with circle URLs without forcing full outerHTML slice
      if (!isCircle) {
        for (const el of candidateEls) {
          if (el.shadowRoot) {
            const sourceHit = el.shadowRoot.querySelector('source[src*="circle.so"],video[src*="circle.so"],video[source*="circle.so"]');
            if (sourceHit) {
              isCircle = true;
              reasons.push('shadowRoot video/source element with circle CDN src');
              break;
            }
          }
        }
      }

      // 3) Fallback: light HTML sample (head + initial body slice)
      if (!isCircle) {
        const sample = document.documentElement.outerHTML.slice(0, 120000);
        if (/cdn-media\.circle\.so|assets-v2\.circle\.so/.test(sample)) {
          isCircle = true;
          reasons.push('HTML sample contains circle CDN + player elements');
        }
      }
    }

    console.log(`🔍 isCircleDomain heuristic: hostname="${hostname}" result=${isCircle} reasons=${reasons.join('; ')}`);
    return isCircle;
  } catch (err) {
    console.warn('⚠️ isCircleDomain heuristic failed:', err);
    return false;
  }
}

/**
 * Check if Circle detector is available for current page
 * @returns {boolean} True if Circle content can be detected
 */
export function isCircleDetectorAvailable() {
  return isCircleDomain() || document.querySelector('media-theme, hls-video, video') !== null;
}

/**
 * Manual test function for debugging Circle detection
 * Call this from the browser console to test detection
 */
export function testCircleDetection() {
  console.log("🧪 MANUAL CIRCLE DETECTION TEST");
  console.log("================================");
  
  console.log("1. Domain check:");
  console.log("   Current hostname:", window.location.hostname);
  console.log("   Is Circle domain:", isCircleDomain());
  
  console.log("\n2. Element search:");
  const mediaThemes = document.querySelectorAll('media-theme');
  console.log(`   Found ${mediaThemes.length} media-theme elements:`, mediaThemes);
  
  const hlsVideos = document.querySelectorAll('hls-video');
  console.log(`   Found ${hlsVideos.length} hls-video elements:`, hlsVideos);
  
  const videos = findAllVideoElements();
  console.log(`   Found ${videos.length} total video elements:`, videos);
  
  console.log("\n3. Shadow DOM inspection:");
  mediaThemes.forEach((mediaTheme, index) => {
    console.log(`   media-theme[${index}]:`);
    console.log(`     innerHTML: ${mediaTheme.innerHTML.substring(0, 200)}...`);
    console.log(`     shadowRoot:`, mediaTheme.shadowRoot);
    if (mediaTheme.shadowRoot) {
      console.log(`     shadowRoot content:`, mediaTheme.shadowRoot.innerHTML);
    }
    console.log(`     attributes:`, Array.from(mediaTheme.attributes).map(attr => `${attr.name}=${attr.value}`));
  });
  
  console.log("\n4. URL search in page content:");
  const pageContent = document.documentElement.outerHTML;
  const circleUrlMatches = pageContent.match(/https:\/\/[^\s"']*(?:circle\.so|cdn-media\.circle\.so)[^\s"']*/g);
  console.log(`   Found ${circleUrlMatches ? circleUrlMatches.length : 0} Circle URLs:`, circleUrlMatches);
  
  console.log("\n5. Detection test:");
  const detectedVideo = findCircleNativeVideo();
  console.log("   Detected video:", detectedVideo);
  
  console.log("\n6. All videos test:");
  const allVideos = findAllCircleVideos();
  console.log("   All detected videos:", allVideos);
  
  return {
    domain: isCircleDomain(),
    mediaThemes: mediaThemes.length,
    hlsVideos: hlsVideos.length,
    totalVideos: videos.length,
    urlMatches: circleUrlMatches ? circleUrlMatches.length : 0,
    detectedVideo,
    allVideos
  };
}

// Make test function available globally for console access
if (typeof window !== 'undefined') {
  window.testCircleDetection = testCircleDetection;
}

/**
 * Find Circle native video on the page
 * @returns {Object|null} Video information or null
 */
export function findCircleNativeVideo() {
  console.log("🔍 Searching for Circle native video...");
  
  try {
    const relaxedCirclePage = isCircleDomain() || isLikelyCircleLessonRoute();

    // Look for media-theme elements (Circle's custom video player)
    const mediaThemes = document.querySelectorAll('media-theme');
    console.log(`🔍 Found ${mediaThemes.length} media-theme elements`);
    
    for (const mediaTheme of mediaThemes) {
      console.log("🔍 Examining media-theme:", mediaTheme);
      // Avoid logging massive declarative shadow DOM templates; it can tank perf and hide timing issues.
      try {
        console.log(
          "🔍 Media-theme attributes:",
          Array.from(mediaTheme.attributes).map((attr) => `${attr.name}=${attr.value}`)
        );
      } catch (_) {}
      
      const videoInfo = extractCircleVideoInfo(mediaTheme);
      if (videoInfo) {
        console.log("✅ Found Circle video:", videoInfo);
        return applyCirclePostContext(videoInfo, mediaTheme);
      }
    }

    // Fallback: Look for hls-video elements directly
    const hlsVideos = document.querySelectorAll('hls-video');
    console.log(`🔍 Found ${hlsVideos.length} hls-video elements`);
    
    for (const hlsVideo of hlsVideos) {
      const videoInfo = extractCircleVideoFromHLS(hlsVideo);
      if (videoInfo) {
        console.log("✅ Found Circle HLS video:", videoInfo);
        return applyCirclePostContext(videoInfo, hlsVideo);
      }
    }

    // Enhanced: Look for any video elements including those in shadow DOM
    const videoElements = findAllVideoElements();
    console.log(`🔍 Found ${videoElements.length} total video elements (including shadow DOM)`);
    
    for (const video of videoElements) {
      console.log("🔍 Checking video element:", video, "src:", video.src || video.currentSrc);
      const src = video.currentSrc || video.src || '';
      const hasCircleHost = /circle\.so|cdn-media\.circle\.so|assets-v2\.circle\.so/i.test(src);
      if (src && (hasCircleHost || (relaxedCirclePage && isLikelyCircleMediaUrl(src)))) {
        const videoInfo = extractCircleVideoFromElement(video);
        if (videoInfo) {
          console.log("✅ Found Circle video from video element:", videoInfo);
          return videoInfo;
        }
      }
    }

    // Additional check: Look for any URLs in the page that might be video sources
    console.log("🔍 Searching for Circle video URLs in page content...");
    const pageContent = document.documentElement.outerHTML;
    const circleUrlMatches = pageContent.match(/https:\/\/[^\s"']*(?:circle\.so|cdn-media\.circle\.so)[^\s"']*/g);
    if (circleUrlMatches) {
      console.log("🔍 Found Circle URLs in page:", circleUrlMatches);
      for (const url of circleUrlMatches) {
        if (url.includes('.mp4') || url.includes('.m3u8')) {
          const videoInfo = {
            id: extractCircleVideoId(url),
            src: url,
            type: url.includes('.m3u8') ? 'hls' : 'mp4',
            platform: 'Circle',
            url: window.location.href,
            title: extractTitleFromPage(),
            source: 'page-content'
          };
          console.log("✅ Found Circle video from page content:", videoInfo);
          return videoInfo;
        }
      }
    }

    console.log("❌ No Circle videos found");
    return null;
  } catch (error) {
    console.error("❌ Error in findCircleNativeVideo:", error);
    return null;
  }
}

/**
 * Find all Circle videos on the page
 * @returns {Array} Array of video information objects
 */
export function findAllCircleVideos() {
  console.log("🔍 Searching for all Circle videos...");

  const videos = [];
  const seenElements = new Set();

  try {
    const relaxedCirclePage = isCircleDomain() || isLikelyCircleLessonRoute();

    // Find all media-theme elements
    const mediaThemes = document.querySelectorAll('media-theme');
    console.log(`🔍 Found ${mediaThemes.length} media-theme elements`);

    mediaThemes.forEach((mediaTheme, index) => {
      const videoInfo = extractCircleVideoInfo(mediaTheme);
      if (videoInfo) {
        videoInfo.elementIndex = index;
        videos.push(videoInfo);
        if (videoInfo.element) seenElements.add(videoInfo.element);
      }
    });

    // Find all hls-video elements
    const hlsVideos = document.querySelectorAll('hls-video');
    console.log(`🔍 Found ${hlsVideos.length} hls-video elements`);

    hlsVideos.forEach((hlsVideo, index) => {
      // Skip if already processed via media-theme
      if (!hlsVideo.closest('media-theme')) {
        const videoInfo = extractCircleVideoFromHLS(hlsVideo);
        if (videoInfo) {
          videoInfo.elementIndex = index;
          videoInfo.source = 'hls-video-direct';
          videos.push(videoInfo);
          if (videoInfo.element) seenElements.add(videoInfo.element);
        }
      }
    });

    // Fallback: direct video elements (common in white-label lesson pages)
    const videoElements = findAllVideoElements();
    videoElements.forEach((video) => {
      try {
        if (!video || seenElements.has(video)) return;
        if (video.closest?.('media-theme, hls-video')) return;

        const src = video.currentSrc || video.src || '';
        const hasCircleHost = /circle\.so|cdn-media\.circle\.so|assets-v2\.circle\.so/i.test(src);
        if (!src || (!hasCircleHost && !(relaxedCirclePage && isLikelyCircleMediaUrl(src)))) return;

        const videoInfo = extractCircleVideoFromElement(video);
        if (videoInfo) {
          videoInfo.source = videoInfo.source || 'video-element-direct';
          videoInfo.elementIndex = videos.length;
          videos.push(videoInfo);
          if (videoInfo.element) seenElements.add(videoInfo.element);
        }
      } catch (_) {}
    });

    const dedupedVideos = dedupeCircleVideos(videos);
    console.log(`✅ Found ${dedupedVideos.length} Circle videos total`);
    return dedupedVideos;
  } catch (error) {
    console.error("❌ Error in findAllCircleVideos:", error);
    return [];
  }
}

function getCircleVideoDedupKey(videoInfo) {
  if (!videoInfo || typeof videoInfo !== 'object') {
    return null;
  }

  const parts = [
    videoInfo.downloadUrl || '',
    videoInfo.src || '',
    videoInfo.id || '',
    videoInfo.postUrl || '',
  ].filter(Boolean);

  if (!parts.length) {
    return null;
  }

  return parts.join('||');
}

function getCircleVideoPriority(videoInfo) {
  const source = String(videoInfo?.source || '');
  if (source.startsWith('media-theme')) return 3;
  if (source.includes('hls')) return 2;
  return 1;
}

function dedupeCircleVideos(videos) {
  const byKey = new Map();

  for (const videoInfo of videos) {
    const key = getCircleVideoDedupKey(videoInfo);
    if (!key) {
      byKey.set(`fallback-${byKey.size}`, videoInfo);
      continue;
    }

    const existing = byKey.get(key);
    if (!existing || getCircleVideoPriority(videoInfo) > getCircleVideoPriority(existing)) {
      byKey.set(key, videoInfo);
    }
  }

  return Array.from(byKey.values());
}

/**
 * Extract video information from a media-theme element
 * @param {Element} mediaTheme - The media-theme element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoInfo(mediaTheme) {
  try {
    console.log("🔍 Extracting info from media-theme element:", mediaTheme);
    
    // Check all attributes of media-theme for video sources
    console.log("🔍 Media-theme attributes:", Array.from(mediaTheme.attributes).map(attr => `${attr.name}=${attr.value}`));

    // Circle often exposes a direct downloadable asset URL even before the HLS player
    // is fully initialized/played. Capture it early so detection can succeed without requiring play.
    const directDownloadUrl = mediaTheme.getAttribute('downloadurl') || mediaTheme.getAttribute('downloadUrl');
    
    // Look for video source in attributes - Circle.so uses 'playbacksrc'
    let videoSrc = null;
    const srcAttributes = ['playbacksrc', 'src', 'data-src', 'data-playback-src'];
    for (const attrName of srcAttributes) {
      const attrValue = mediaTheme.getAttribute(attrName);
      if (attrValue && (attrValue.includes('circle.so') || attrValue.includes('.mp4') || attrValue.includes('.m3u8'))) {
        videoSrc = attrValue;
        console.log(`✅ Found video source in ${attrName}:`, videoSrc);
        break;
      }
    }
    
    // If we found a video source in attributes, create video info from that
    if (videoSrc) {
      const videoInfo = {
        id: extractCircleVideoId(videoSrc),
        src: videoSrc,
        type: videoSrc.includes('.m3u8') ? 'hls' : 'mp4',
        platform: 'Circle',
        url: window.location.href,
        title: extractTitleFromPage(mediaTheme),
        source: 'media-theme-playbacksrc',
        element: mediaTheme
      };
      
      // Try to get additional metadata from media-theme attributes
      if (directDownloadUrl) videoInfo.downloadUrl = directDownloadUrl;
      
      const template = mediaTheme.getAttribute('template');
      if (template) {
        videoInfo.template = template;
      }
      
      const poster = mediaTheme.getAttribute('poster');
      if (poster) {
        videoInfo.poster = poster;
        if (!videoInfo.thumbnail) {
          videoInfo.thumbnail = poster; // normalize for popup UI
        }
      }
      
      // Look for quality and resolution info
      const quality = mediaTheme.getAttribute('quality');
      if (quality) {
        videoInfo.quality = quality;
      }
      
      console.log("✅ Created video info from media-theme playbacksrc:", videoInfo);
      return applyCirclePostContext(videoInfo, mediaTheme);
    }
    
    // Look for the hls-video element within the media-theme (regular DOM)
    let hlsVideo = mediaTheme.querySelector('hls-video');
    
    // Look in shadow DOM if not found in regular DOM
    if (!hlsVideo && mediaTheme.shadowRoot) {
      hlsVideo = mediaTheme.shadowRoot.querySelector('hls-video');
      console.log("🔍 Searching in shadow DOM for hls-video:", hlsVideo);
    }
    
    // Look for regular video elements in shadow DOM
    let videoElement = mediaTheme.querySelector('video');
    if (!videoElement && mediaTheme.shadowRoot) {
      videoElement = mediaTheme.shadowRoot.querySelector('video');
      console.log("🔍 Found video element in shadow DOM:", videoElement);
    }
    
    // If we found an hls-video element, extract from it
    if (hlsVideo) {
      const videoInfo = extractCircleVideoFromHLS(hlsVideo);
      if (videoInfo) {
        // Add media-theme specific info
        if (directDownloadUrl) {
          videoInfo.downloadUrl = directDownloadUrl;
          console.log("✅ Found download URL from media-theme:", directDownloadUrl);
        }
        
        videoInfo.source = 'media-theme-hls';
        videoInfo.platform = 'Circle';
        return videoInfo;
      }
    }
    
    // If we found a regular video element, extract from it
    if (videoElement) {
      const videoInfo = extractCircleVideoFromElement(videoElement);
      if (videoInfo) {
        videoInfo.source = 'media-theme-video';
        if (directDownloadUrl) videoInfo.downloadUrl = directDownloadUrl;
        return videoInfo;
      }
    }

    // Last-chance: if Circle gave us a direct downloadable asset URL, treat that as a detected video
    // even if the player hasn't attached src yet (common until user presses play).
    if (directDownloadUrl && /assets-v2\.circle\.so|cdn-media\.circle\.so|circle\.so/i.test(directDownloadUrl)) {
      const poster = mediaTheme.getAttribute('poster') || undefined;
      const inferredType =
        /\.m3u8(?:$|[?#])/i.test(directDownloadUrl) ? 'hls' : 'direct';

      const videoInfo = {
        id: extractCircleVideoId(directDownloadUrl),
        src: directDownloadUrl,
        downloadUrl: directDownloadUrl,
        type: inferredType,
        platform: 'Circle',
        url: window.location.href,
        title: extractTitleFromPage(mediaTheme),
        poster,
        thumbnail: poster,
        source: 'media-theme-downloadurl-only',
        element: mediaTheme,
      };

      console.log("✅ Created video info from media-theme downloadurl only:", videoInfo);
      return applyCirclePostContext(videoInfo, mediaTheme);
    }

    console.log("❌ No video found in media-theme");
    return null;
  } catch (error) {
    console.error("❌ Error extracting Circle video info:", error);
    return null;
  }
}

/**
 * Extract video information from an hls-video element
 * @param {Element} hlsVideo - The hls-video element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoFromHLS(hlsVideo) {
  try {
    console.log("🔍 Extracting info from hls-video element:", hlsVideo);
    console.log("🔍 HLS-video attributes:", Array.from(hlsVideo.attributes).map(attr => `${attr.name}=${attr.value}`));
    
    let src = hlsVideo.getAttribute('src') || hlsVideo.src;
    
    // Check for alternative src attributes
    if (!src) {
      const altSrcAttrs = ['data-src', 'playbacksrc', 'data-playback-src'];
      for (const attrName of altSrcAttrs) {
        src = hlsVideo.getAttribute(attrName);
        if (src) {
          console.log(`✅ Found src in ${attrName}:`, src);
          break;
        }
      }
    }
    
    if (!src) {
      // Some Circle builds don't expose a src attribute on <hls-video> and only attach <source> tags.
      const pickSourceUrl = (root) => {
        try {
          const sources = root?.querySelectorAll ? root.querySelectorAll('source[src]') : [];
          for (const s of sources) {
            const u = s.getAttribute('src') || '';
            const t = (s.getAttribute('type') || '').toLowerCase();
            if (!u) continue;
            if (
              t.includes('mpegurl') ||
              /\.m3u8(?:$|[?#])/i.test(u) ||
              /cdn-media\.circle\.so|assets-v2\.circle\.so|circle\.so/i.test(u)
            ) {
              return u;
            }
          }
        } catch (_) {}
        return null;
      };

      src = pickSourceUrl(hlsVideo) || pickSourceUrl(hlsVideo.shadowRoot);

      // If still not found, inspect a nested <video> element (light/shadow DOM)
      if (!src) {
        const nestedVideo =
          hlsVideo.querySelector?.('video') ||
          hlsVideo.shadowRoot?.querySelector?.('video') ||
          null;
        if (nestedVideo) {
          const candidate = nestedVideo.currentSrc || nestedVideo.src || '';
          if (candidate && !candidate.startsWith('blob:') && isLikelyCircleMediaUrl(candidate)) {
            src = candidate;
          } else {
            src = pickSourceUrl(nestedVideo);
          }
        }
      }

      if (!src) {
        console.log("❌ No src found in hls-video (attributes or <source> tags)");
        return null;
      }
    }

    console.log("✅ Found HLS source:", src);

    // Look for the actual video element inside hls-video shadow DOM or as child
    let videoElement = hlsVideo.querySelector('video');
    if (!videoElement && hlsVideo.shadowRoot) {
      videoElement = hlsVideo.shadowRoot.querySelector('video');
      console.log("🔍 Found video element in hls-video shadow DOM:", videoElement);
    }

    // Check if hls-video element itself has video properties
    if (!videoElement) {
      // Sometimes hls-video extends video element directly
      if (hlsVideo.duration || hlsVideo.videoWidth || hlsVideo.videoHeight) {
        videoElement = hlsVideo;
        console.log("🔍 Using hls-video element as video source");
      }
    }

    const videoInfo = {
      id: extractCircleVideoId(src),
      src: src,
      poster: hlsVideo.getAttribute('poster'),
      thumbnail: hlsVideo.getAttribute('poster') || undefined,
      type: 'hls',
      platform: 'Circle',
      url: window.location.href,
      title: extractTitleFromPage(hlsVideo),
      element: hlsVideo
    };

    // Get video element properties if available
    if (videoElement) {
      console.log("🔍 Video element properties:", {
        duration: videoElement.duration,
        videoWidth: videoElement.videoWidth,
        videoHeight: videoElement.videoHeight,
        readyState: videoElement.readyState,
        networkState: videoElement.networkState
      });
      
      if (videoElement.duration && !isNaN(videoElement.duration)) {
        videoInfo.duration = videoElement.duration;
      }
      if (videoElement.videoWidth) {
        videoInfo.width = videoElement.videoWidth;
      }
      if (videoElement.videoHeight) {
        videoInfo.height = videoElement.videoHeight;
      }
    }

    // Extract additional info from URL patterns
    const urlInfo = parseCircleMediaUrl(src);
    if (urlInfo) {
      Object.assign(videoInfo, urlInfo);
    }

    console.log("✅ Extracted Circle video info:", videoInfo);
    return applyCirclePostContext(videoInfo, hlsVideo);
  } catch (error) {
    console.error("❌ Error extracting from hls-video:", error);
    return null;
  }
}

/**
 * Extract video information from a regular video element with Circle URLs
 * @param {Element} video - The video element
 * @returns {Object|null} Video information or null
 */
function extractCircleVideoFromElement(video) {
  try {
    console.log("🔍 Extracting info from video element:", video);
    
    let src = video.currentSrc || video.src || '';

    // Many Circle players set the <video> src to blob: and keep the real media URL in <source> tags.
    try {
      const sources = Array.from(video.querySelectorAll?.('source[src]') || []);
      const best = sources.find((s) => {
        const u = s.getAttribute('src') || '';
        const t = (s.getAttribute('type') || '').toLowerCase();
        return (
          !!u &&
          (t.includes('mpegurl') ||
            /\.m3u8(?:$|[?#])/i.test(u) ||
            /cdn-media\.circle\.so|assets-v2\.circle\.so|circle\.so/i.test(u))
        );
      });
      const sourceSrc = best?.getAttribute?.('src') || '';
      if (
        sourceSrc &&
        (!src ||
          src.startsWith('blob:') ||
          src.startsWith('data:') ||
          !isLikelyCircleMediaUrl(src))
      ) {
        src = sourceSrc;
      }
    } catch (_) {}

    const hasCircleHost = /circle\.so|cdn-media\.circle\.so|assets-v2\.circle\.so/i.test(src);
    const relaxedCirclePage = isCircleDomain() || isLikelyCircleLessonRoute();
    if (!src || (!hasCircleHost && !(relaxedCirclePage && isLikelyCircleMediaUrl(src)))) {
      return null;
    }

    const videoInfo = {
      id: extractCircleVideoId(src),
      src: src,
      poster: video.poster,
      thumbnail: video.poster || undefined,
      type: src.includes('.m3u8') ? 'hls' : 'mp4',
      platform: 'Circle',
      url: window.location.href,
      title: extractTitleFromPage(video),
      element: video
    };

    if (video.duration && !isNaN(video.duration)) {
      videoInfo.duration = video.duration;
    }
    if (video.videoWidth) {
      videoInfo.width = video.videoWidth;
    }
    if (video.videoHeight) {
      videoInfo.height = video.videoHeight;
    }

    const urlInfo = parseCircleMediaUrl(src);
    if (urlInfo) {
      Object.assign(videoInfo, urlInfo);
    }

    return applyCirclePostContext(videoInfo, video);
  } catch (error) {
    console.error("❌ Error extracting from video element:", error);
    return null;
  }
}

/**
 * Extract video ID from Circle URL
 * @param {string} url - The video URL
 * @returns {string|null} Video ID or null
 */
function extractCircleVideoId(url) {
  try {
    console.log("🔍 Extracting Circle video ID from URL:", url);
    
    // Pattern: https://cdn-media.circle.so/.../UUID/...
    const uuidMatch = url.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    if (uuidMatch) {
      console.log("✅ Found UUID ID:", uuidMatch[1]);
      return uuidMatch[1];
    }

    // Pattern: https://assets-v2.circle.so/HASH
    const hashMatch = url.match(/assets-v2\.circle\.so\/([a-zA-Z0-9]+)/);
    if (hashMatch) {
      console.log("✅ Found hash ID:", hashMatch[1]);
      return hashMatch[1];
    }
    
    // Pattern: /bcdn_token=[TOKEN]
    const tokenMatch = url.match(/bcdn_token=([a-zA-Z0-9_-]+)/);
    if (tokenMatch) {
      console.log("✅ Found token ID:", tokenMatch[1]);
      return tokenMatch[1];
    }

    // Fallback: extract from path
    const pathMatch = url.match(/\/([^\/\?]+)\.(?:mp4|m3u8)/);
    if (pathMatch) {
      console.log("✅ Found path ID:", pathMatch[1]);
      return pathMatch[1];
    }
    
    // Last resort: use timestamp
    const timestamp = Date.now().toString();
    console.log("⚠️ Using timestamp as fallback ID:", timestamp);
    return timestamp;
  } catch (error) {
    console.error("❌ Error extracting Circle video ID:", error);
    return Date.now().toString();
  }
}

/**
 * Parse Circle media URL to extract additional information
 * @param {string} url - The media URL
 * @returns {Object|null} Additional URL information
 */
function parseCircleMediaUrl(url) {
  try {
    const urlObj = new URL(url);
    const info = {};

    // Extract token information if present
    const token = urlObj.searchParams.get('bcdn_token');
    if (token) {
      info.token = token;
    }

    const tokenPath = urlObj.searchParams.get('token_path');
    if (tokenPath) {
      info.tokenPath = tokenPath;
    }

    const expires = urlObj.searchParams.get('expires');
    if (expires) {
      info.expires = parseInt(expires);
      info.expiresDate = new Date(parseInt(expires) * 1000);
    }

    // Check if it's an HLS playlist
    if (url.includes('.m3u8')) {
      info.isHLS = true;
      info.format = 'hls';
    }

    // Extract quality information from path
    if (url.includes('/hls/')) {
      info.streamType = 'hls';
    }

    return Object.keys(info).length > 0 ? info : null;
  } catch (error) {
    console.error("❌ Error parsing Circle media URL:", error);
    return null;
  }
}

function findCirclePostContainer(targetElement) {
  if (!targetElement || !(targetElement instanceof Element)) {
    return null;
  }

  const selectors = [
    '[data-testid="post-content-wrapper"]',
    '[data-testid="post-body"]',
    '[data-testid="post-body-inside"]',
    '.post__post',
    '.post__content',
    'article',
  ];

  for (const selector of selectors) {
    const container = targetElement.closest(selector);
    if (container) {
      return container;
    }
  }

  return null;
}

function findCirclePostTitleElement(container) {
  if (!container) return null;

  const selectors = [
    'h1 a[href*="/c/"]',
    'h2 a[href*="/c/"]',
    'h3 a[href*="/c/"]',
    'h4 a[href*="/c/"]',
    'h1',
    'h2',
    'h3',
    'h4',
  ];

  for (const selector of selectors) {
    const element = container.querySelector(selector);
    const text = element?.textContent?.trim();
    if (element && text && text.length > 2) {
      return element;
    }
  }

  return null;
}

function extractCirclePostContext(targetElement) {
  const container = findCirclePostContainer(targetElement);
  if (!container) {
    return null;
  }

  const context = { container };
  const titleElement = findCirclePostTitleElement(container);
  const titleText = titleElement?.textContent?.trim();
  if (titleText) {
    context.title = titleText;
  }

  const headingLink = titleElement?.closest?.('a[href*="/c/"]') || titleElement;
  const permalinkCandidate =
    headingLink?.matches?.('a[href*="/c/"]')
      ? headingLink
      : container.querySelector(
          'h1 a[href*="/c/"], h2 a[href*="/c/"], h3 a[href*="/c/"], h4 a[href*="/c/"], a[href*="/c/"]'
        );

  if (permalinkCandidate?.getAttribute) {
    const href = permalinkCandidate.getAttribute('href');
    if (href) {
      try {
        context.postUrl = new URL(href, window.location.href).href;
      } catch (_) {
        context.postUrl = href;
      }
    }
  }

  const ownerLink = container.querySelector('a[href^="/u/"]');
  const ownerText = ownerLink?.textContent?.trim();
  if (ownerText) {
    context.owner = ownerText;
  }

  const description = Array.from(container.querySelectorAll('p'))
    .map((paragraph) => paragraph.textContent?.trim() || '')
    .find((text) => text && text.length > 20);
  if (description) {
    context.description = description;
  }

  return context;
}

function applyCirclePostContext(videoInfo, targetElement) {
  if (!videoInfo || typeof videoInfo !== 'object') {
    return videoInfo;
  }

  const context = extractCirclePostContext(targetElement || videoInfo.element);
  videoInfo.pageUrl = videoInfo.pageUrl || window.location.href;

  if (context?.title) {
    videoInfo.title = context.title;
    videoInfo.postTitle = context.title;
  } else if (!videoInfo.title) {
    videoInfo.title = extractTitleFromPage();
  }

  if (context?.postUrl) {
    videoInfo.postUrl = context.postUrl;
    videoInfo.url = context.postUrl;
  } else if (!videoInfo.url) {
    videoInfo.url = window.location.href;
  }

  if (context?.owner && !videoInfo.owner) {
    videoInfo.owner = context.owner;
  }

  if (context?.description && !videoInfo.description) {
    videoInfo.description = context.description;
  }

  const host = targetElement || videoInfo.element;
  if (host?.getBoundingClientRect) {
    try {
      const rect = host.getBoundingClientRect();
      videoInfo.viewportTop = Math.round(rect.top);
      videoInfo.pageTop = Math.round(rect.top + window.scrollY);
      videoInfo.isInViewport = rect.bottom > 0 && rect.top < window.innerHeight;
    } catch (_) {}
  }

  return videoInfo;
}

function toSerializableCircleVideoInfo(videoInfo) {
  if (!videoInfo || typeof videoInfo !== 'object') {
    return videoInfo;
  }

  const clone = { ...videoInfo };
  delete clone.element;
  return clone;
}

/**
 * Extract title from the current page
 * @returns {string} Page title or fallback
 */
function extractTitleFromPage(targetElement = null) {
  try {
    const context = targetElement ? extractCirclePostContext(targetElement) : null;
    if (context?.title) {
      return context.title;
    }

    // Try various selectors for title
    const titleSelectors = [
      'h1',
      '[data-title]',
      '.title',
      '.video-title',
      'title'
    ];

    for (const selector of titleSelectors) {
      const element = document.querySelector(selector);
      if (element && element.textContent.trim()) {
        return element.textContent.trim();
      }
    }

    return document.title || 'Circle Video';
  } catch (error) {
    console.error("❌ Error extracting title:", error);
    return 'Circle Video';
  }
}

/**
 * Get download information for Circle video
 * @param {Object} videoInfo - Video information object
 * @returns {Promise<Object>} Download information
 */
export async function getCircleDownloadInfo(videoInfo) {
  try {
    console.log("🔍 Getting Circle download info for:", videoInfo);

    const downloadInfo = {
      platform: 'Circle',
      id: videoInfo.id,
      title: videoInfo.title || 'Circle Video',
      url: videoInfo.url,
      type: videoInfo.type || 'hls'
    };

    // If we have a direct download URL from the media-theme element
    if (videoInfo.downloadUrl) {
      downloadInfo.directUrl = videoInfo.downloadUrl;
      downloadInfo.method = 'direct';
      console.log("✅ Using direct download URL:", videoInfo.downloadUrl);
      return downloadInfo;
    }

    // For HLS streams, we need to handle them specially
    if (videoInfo.isHLS || videoInfo.src.includes('.m3u8')) {
      downloadInfo.hlsUrl = videoInfo.src;
      downloadInfo.method = 'hls';
      
      // Try to get the master playlist to find quality options
      try {
        const response = await fetch(videoInfo.src);
        if (response.ok) {
          const playlistContent = await response.text();
          downloadInfo.playlist = playlistContent;
          downloadInfo.qualities = parseHLSPlaylist(playlistContent, videoInfo.src);
        }
      } catch (fetchError) {
        console.warn("⚠️ Could not fetch HLS playlist:", fetchError);
      }
    } else {
      // Direct MP4 or other format
      downloadInfo.directUrl = videoInfo.src;
      downloadInfo.method = 'direct';
    }

    // Add metadata
    if (videoInfo.duration) {
      downloadInfo.duration = videoInfo.duration;
    }
    if (videoInfo.width && videoInfo.height) {
      downloadInfo.resolution = `${videoInfo.width}x${videoInfo.height}`;
    }
    if (videoInfo.poster) {
      downloadInfo.thumbnail = videoInfo.poster;
    }
    if (!downloadInfo.thumbnail && videoInfo.thumbnail) {
      downloadInfo.thumbnail = videoInfo.thumbnail;
    }

    console.log("✅ Circle download info prepared:", downloadInfo);
    return downloadInfo;
  } catch (error) {
    console.error("❌ Error getting Circle download info:", error);
    throw error;
  }
}

/**
 * Parse HLS playlist to extract quality options
 * @param {string} playlistContent - The HLS playlist content
 * @param {string} baseUrl - Base URL for resolving relative URLs
 * @returns {Array} Array of quality options
 */
function parseHLSPlaylist(playlistContent, baseUrl) {
  try {
    const qualities = [];
    const lines = playlistContent.split('\n');
    
    let currentQuality = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      
      if (line.startsWith('#EXT-X-STREAM-INF:')) {
        // Parse stream info
        currentQuality = {};
        
        const resolutionMatch = line.match(/RESOLUTION=(\d+)x(\d+)/);
        if (resolutionMatch) {
          currentQuality.width = parseInt(resolutionMatch[1]);
          currentQuality.height = parseInt(resolutionMatch[2]);
          currentQuality.resolution = `${currentQuality.width}x${currentQuality.height}`;
        }
        
        const bandwidthMatch = line.match(/BANDWIDTH=(\d+)/);
        if (bandwidthMatch) {
          currentQuality.bandwidth = parseInt(bandwidthMatch[1]);
          currentQuality.bitrate = Math.round(currentQuality.bandwidth / 1000) + 'k';
        }
        
        const codecsMatch = line.match(/CODECS="([^"]+)"/);
        if (codecsMatch) {
          currentQuality.codecs = codecsMatch[1];
        }
        
      } else if (currentQuality && line && !line.startsWith('#')) {
        // This is the URL for the current quality
        currentQuality.url = new URL(line, baseUrl).href;
        qualities.push(currentQuality);
        currentQuality = null;
      }
    }
    
    // Sort by resolution (highest first)
    qualities.sort((a, b) => {
      if (a.height && b.height) return b.height - a.height;
      if (a.bandwidth && b.bandwidth) return b.bandwidth - a.bandwidth;
      return 0;
    });
    
    console.log("✅ Parsed HLS qualities:", qualities);
    return qualities;
  } catch (error) {
    console.error("❌ Error parsing HLS playlist:", error);
    return [];
  }
}

export default {
  isCircleDomain,
  findCircleNativeVideo,
  findAllCircleVideos,
  attachCircleDownloadButtons,
  getCircleDownloadInfo,
  isCircleDetectorAvailable
};

// =====================================================================================
// Overlay Button Injection (Circle)
// =====================================================================================
// We follow the same lightweight absolute-position overlay pattern used by other
// detectors (Loom / Vimeo / YouTube / Wistia / Skool). We purposely keep this inside
// the detector file to avoid yet another small module and to ensure availability once
// the ES module is imported by the content script.

function __circle_buildDownloadButton(info) {
  const btn = document.createElement('button');
  btn.textContent = 'Download';
  btn.title = info.title || 'Circle video';
  btn.style.setProperty('pointer-events', 'auto', 'important');
  btn.style.setProperty('position', 'relative', 'important');
  btn.style.setProperty('display', 'inline-block', 'important');
  btn.style.setProperty('margin', '0', 'important');
  btn.style.padding = '6px 10px';
  btn.style.border = 'none';
  btn.style.borderRadius = '6px';
  const cs = getComputedStyle(document.documentElement);
  const brandAccent = (cs.getPropertyValue('--brand-accent') || '').trim() || '#d3513e';
  const brandAccentHover = (cs.getPropertyValue('--brand-accent-hover') || '').trim() || '#0693e3';
  btn.style.background = brandAccent;
  btn.style.color = '#fff';
  btn.style.fontSize = '12px';
  btn.style.setProperty('white-space', 'nowrap', 'important');
  btn.style.cursor = 'pointer';
  btn.style.boxShadow = '0 2px 6px rgba(0,0,0,0.3)';
  btn.style.backdropFilter = 'blur(2px)';
  btn.addEventListener('mouseenter', () => { btn.style.background = brandAccentHover; });
  btn.addEventListener('mouseleave', () => { btn.style.background = brandAccent; });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      const serializableInfo = toSerializableCircleVideoInfo(info);
      __circle_sendRuntimeMessageSafely({
        action: 'downloadVideo',
        url: serializableInfo.downloadUrl || serializableInfo.src || serializableInfo.url,
        videoInfo: serializableInfo
      }, (response) => {
        try {
          if (chrome.runtime.lastError) {
            console.error('❌ Failed to trigger Circle download:', chrome.runtime.lastError.message);
            return;
          }
          if (!response?.success) {
            console.error('❌ Failed to trigger Circle download:', response?.error || 'No response from background');
          }
        } catch (err) {
          console.error('❌ Failed to read Circle download response:', err);
        }
      });
    } catch (err) {
      console.error('❌ Failed to trigger Circle download:', err);
    }
  });
  return btn;
}

function __circle_sendRuntimeMessageSafely(message, responseHandler = null) {
  try {
    if (typeof chrome === 'undefined' || !chrome.runtime?.id || !chrome.runtime?.sendMessage) {
      throw new Error('Extension runtime is unavailable. Refresh this page after reloading the extension.');
    }

    chrome.runtime.sendMessage(message, (response) => {
      try {
        const runtimeError = chrome.runtime?.lastError;
        if (runtimeError) {
          console.error('❌ Failed to trigger Circle download:', runtimeError.message);
          return;
        }
        if (typeof responseHandler === 'function') {
          responseHandler(response);
        }
      } catch (err) {
        console.error('❌ Failed to read Circle download response:', err);
      }
    });
    return true;
  } catch (err) {
    console.error('❌ Circle Downloader extension context is stale. Refresh the page and try again.', err);
    return false;
  }
}

function __circle_attachButtonToHost(hostEl, info) {
  if (!hostEl || !(hostEl instanceof HTMLElement) || !info) return;

  const attachTarget = hostEl;

  // Guard: skip if host (or any ancestor) is inside an editor environment
  try {
    if (hostEl.closest('.ProseMirror, .tiptap, [data-readonly], [contenteditable]')) return;
  } catch (_) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'circle');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');
  container.setAttribute('data-platform', 'circle');

  const btn = __circle_buildDownloadButton(info);
  container.appendChild(btn);

  // Ensure relative context on the positioning ancestor (hostEl, not shadow root document fragment)
  const computed = window.getComputedStyle(hostEl);
  if (computed.position === 'static') hostEl.style.position = 'relative';
  if (!hostEl.id) { try { hostEl.id = 'circle-el-' + Math.random().toString(36).slice(2, 9); } catch (_) {} }

  const existing = attachTarget.querySelector?.('div[data-skool-dl-btn]');
  if (existing) {
    try { hostEl.dataset.skoolDlBtnAttached = 'true'; } catch (_) {}
    return;
  }
  try { hostEl.dataset.skoolDlBtnAttached = 'true'; } catch (_) {}
  container.setAttribute('data-for-element-id', hostEl.id);
  try { attachTarget.appendChild(container); } catch (err) { console.warn('Failed to append Circle overlay', err); }
}

function __circle_resolveOverlayHost(info) {
  let node = info?.element || null;
  if (!(node instanceof Node)) {
    return document.querySelector(
      '.group.relative.flex.flex-col, #file-wrapper, media-theme, hls-video, video, #compass-app-root'
    );
  }

  let current = node;
  try {
    let root = current.getRootNode?.();
    while (root && root.host) {
      current = root.host;
      root = current.getRootNode?.();
      if (!root || root === current) break;
    }
  } catch (_) {}

  if (!(current instanceof HTMLElement)) {
    return document.querySelector(
      '.group.relative.flex.flex-col, #file-wrapper, media-theme, hls-video, video, #compass-app-root'
    );
  }

  return (
    current.closest('.group.relative.flex.flex-col') ||
    current.closest('#file-wrapper') ||
    current.closest('media-theme') ||
    current.closest('hls-video') ||
    current ||
    current.closest('#compass-app-root')
  );
}

export function attachCircleDownloadButtons() {
  try {
    const wrappers = Array.from(document.querySelectorAll('.group.relative.flex.flex-col')).filter(
      (wrapper) => wrapper.querySelector('media-theme')
    );

    if (!wrappers.length) {
      const videos = findAllCircleVideos();
      for (const info of videos) {
        const candidate = __circle_resolveOverlayHost(info);
        if (!candidate) continue;
        __circle_attachButtonToHost(candidate, info);
      }
      return;
    }

    for (let index = 0; index < wrappers.length; index += 1) {
      const wrapper = wrappers[index];
      const mediaTheme = wrapper.querySelector('media-theme');
      if (!mediaTheme) continue;
      const info = extractCircleVideoInfo(mediaTheme);
      if (!info) continue;
      info.elementIndex = index;
      __circle_attachButtonToHost(wrapper, info);
    }
  } catch (e) {
    console.warn('⚠️ Failed to attach Circle buttons:', e);
  }
}

let __circleAttachTimer = null;

function __circleScheduleAttach(delay = 180) {
  if (__circleAttachTimer) {
    clearTimeout(__circleAttachTimer);
  }
  __circleAttachTimer = setTimeout(() => {
    __circleAttachTimer = null;
    try { attachCircleDownloadButtons(); } catch (_) {}
  }, delay);
}

// Auto-init & mutation observer similar to YouTube pattern
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__circleButtonsObserverAttached) {
      window.__circleButtonsObserverAttached = true;
      const init = () => { __circleScheduleAttach(0); };
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init, { once: true });
      } else {
        setTimeout(init, 300);
      }
      setTimeout(() => __circleScheduleAttach(0), 1200);
      setTimeout(() => __circleScheduleAttach(0), 2600);
      window.addEventListener('scroll', () => __circleScheduleAttach(140), { passive: true });
      document.addEventListener('visibilitychange', () => __circleScheduleAttach(140));

      const obs = new MutationObserver((mutations) => {
        let shouldAttach = false;
        for (const m of mutations) {
          if (
            m.type === 'attributes' &&
            m.target instanceof Element &&
            (m.target.matches?.('media-theme, hls-video, video') ||
              m.target.closest?.('media-theme, hls-video, video'))
          ) {
            shouldAttach = true;
            break;
          }
          if (m.type === 'childList' && m.addedNodes.length) {
            for (const node of m.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (
                  el.matches?.('media-theme, hls-video, video') ||
                  el.querySelector?.('media-theme, hls-video, video')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) __circleScheduleAttach(220);
      });
      const startObserving = () => {
        try {
          obs.observe(document.documentElement || document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['src', 'playbacksrc', 'downloadurl', 'downloadUrl', 'poster', 'class', 'style'],
          });
        } catch (_) {}
      };
      try { startObserving(); } catch (e) {
        document.addEventListener('DOMContentLoaded', startObserving, { once: true });
      }
    }
  } catch (_) {}
}
