/**
 * Loom Video Detector (Enhanced)
 *
 * Detects and extracts Loom video information from various sources:
 * - Iframe embeds
 * - Video elements with data attributes
 * - Video elements with Loom classes/IDs
 * - Direct links
 * - Script tags
 *
 * Enhanced to allow download button overlays on ANY domain that contains a Loom embed
 * (previously restricted to Skool-only pages).
 */

// ------------------------------------------------------------
// Utility helpers
// ------------------------------------------------------------
function canonicalizeLoomId(maybe) {
  if (!maybe) return null;
  if (maybe.length === 32 && /^[a-f0-9]+$/i.test(maybe)) return maybe.toLowerCase();
  return null; // treat as non-canonical (may be shortened / partial)
}

function hasLoomEmbedOnPage() {
  try {
    return !!document.querySelector(
      'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"], video[data-loom-video-id], video[id*="Loom"], video[class*="loom" i], a[href*="loom.com/share/"]'
    );
  } catch (_) {
    return false;
  }
}

// Legacy compatibility (other modules might import / check it)
function isSkoolPage() {
  try {
    const host = window.location.hostname || '';
    return host.endsWith('skool.com');
  } catch (_) {
    return false;
  }
}

export function isLoomDomain() {
  return window.location.href.includes('loom.com');
}

// ------------------------------------------------------------
// Primary single detection
// ------------------------------------------------------------
export function findLoomEmbed() {
  console.log('🔍 Searching for Loom embeds...');

  // Priority 1: Look for Loom iframe embeds
  const iframe = document.querySelector(
    'iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]'
  );
  if (iframe && iframe.src) {
    const videoId = iframe.src.match(/(?:embed|share)\/([a-f0-9]{32})/)?.[1];
    if (videoId) {
      console.log('✅ Found Loom iframe embed:', videoId);

      // Attempt thumbnail discovery via scripts
      let thumbnail = null;
      const scripts = document.querySelectorAll('script');
      for (const script of scripts) {
        const content = script.textContent || script.innerHTML || '';
        if (!content) continue;

        const thumbnailRegex = /https?:\/\/[^"'\s]*loom[^"'\s]*thumbnail[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
        const thumbnailMatches = content.match(thumbnailRegex);
        if (thumbnailMatches && thumbnailMatches.length) {
          const matchWithVideoId = thumbnailMatches.find(u => u.includes(videoId));
          thumbnail = matchWithVideoId || thumbnailMatches[0];
          break;
        }

        const cdnRegex = /https?:\/\/cdn\.loom\.com\/[^"'\s]+\.(gif|jpg|jpeg|png|webp)/gi;
        const cdnMatches = content.match(cdnRegex);
        if (cdnMatches && cdnMatches.length) {
          const matchWithVideoId = cdnMatches.find(u => u.includes(videoId));
          thumbnail = matchWithVideoId || cdnMatches[0];
          break;
        }

        if (content.includes(videoId) && content.includes('loom.com')) {
          const imageRegex = /https?:\/\/[^"'\s]*\.(gif|jpg|jpeg|png|webp)/gi;
            const imageMatches = content.match(imageRegex) || [];
            const loomImage = imageMatches.find(u => u.includes('loom.com'));
            if (loomImage) { thumbnail = loomImage; break; }
        }
      }

      if (!thumbnail) {
        for (const img of document.querySelectorAll('img')) {
          if (img.src && img.src.includes('loom.com') && img.src.includes(videoId)) {
            thumbnail = img.src; break;
          }
        }
      }

      return {
        id: videoId,
        title: iframe.title || iframe.getAttribute('aria-label') || `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        embedSrc: iframe.src,
        element: iframe,
        platform: 'Loom',
        source: 'iframe_embed',
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail,
      };
    }
  }

  // Priority 2: Video element with data-loom-video-id
  const videoElement = document.querySelector('video[data-loom-video-id]');
  if (videoElement) {
    const rawId = videoElement.getAttribute('data-loom-video-id');
    if (rawId) {
      let canonicalId = canonicalizeLoomId(rawId);
      if (!canonicalId) {
        // Try share link
        const shareLink = document.querySelector('a[href*="loom.com/share/"]');
        const linkId = shareLink?.href?.match(/loom\.com\/share\/([a-f0-9]{32})/)?.[1];
        if (linkId) canonicalId = linkId;
        if (!canonicalId) {
          try {
            for (const s of document.querySelectorAll('script')) {
              const txt = s.textContent || '';
              const m = txt.match(/loom\.com\/(?:embed|share)\/([a-f0-9]{32})/);
              if (m && m[1]) { canonicalId = m[1]; break; }
            }
          } catch (_) {}
        }
      }
      const finalId = canonicalId || rawId;
      return {
        id: finalId,
        rawId,
        title: videoElement.getAttribute('title') || videoElement.getAttribute('aria-label') || `Loom Video ${finalId}`,
        url: `https://www.loom.com/share/${finalId}`,
        element: videoElement,
        platform: 'Loom',
        source: 'video_element',
        pageUrl: window.location.href,
        pageTitle: document.title,
        thumbnail: videoElement.poster || null,
      };
    }
  }

  // Priority 3: video elements with Loom-related classes/ids
  const loomVideoElements = document.querySelectorAll('video[id*="Loom"], video[class*="loom" i], video[class*="Loom"]');
  for (const video of loomVideoElements) {
    const src = video.src || video.getAttribute('src');
    if (src && src.includes('loom.com')) {
      const videoId = src.match(/([a-f0-9]{32})/)?.[1];
      if (videoId) {
        return {
          id: videoId,
          title: video.getAttribute('title') || video.getAttribute('aria-label') || `Loom Video ${videoId}`,
          url: `https://www.loom.com/share/${videoId}`,
          element: video,
          platform: 'Loom',
          source: 'video_src',
          pageUrl: window.location.href,
          pageTitle: document.title,
          thumbnail: video.poster || null,
        };
      }
    }
  }

  // Priority 4: link
  const loomLink = document.querySelector('a[href*="loom.com/share/"]');
  if (loomLink && loomLink.href) {
    const videoId = loomLink.href.match(/loom\.com\/share\/([a-f0-9]{32})/)?.[1];
    if (videoId) {
      return {
        id: videoId,
        title: loomLink.textContent.trim() || loomLink.getAttribute('aria-label') || `Loom Video ${videoId}`,
        url: loomLink.href,
        element: loomLink,
        platform: 'Loom',
        source: 'link',
        pageUrl: window.location.href,
        pageTitle: document.title,
      };
    }
  }

  // Priority 5: script discovery
  for (const script of document.querySelectorAll('script')) {
    const content = script.textContent || script.innerHTML || '';
    if (!content || !content.includes('loom.com')) continue;
    const match = content.match(/loom\.com\/(?:embed|share)\/([a-f0-9]{32})/);
    if (match && match[1]) {
      const videoId = match[1];
      return {
        id: videoId,
        title: `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        platform: 'Loom',
        source: 'script',
        pageUrl: window.location.href,
        pageTitle: document.title,
      };
    }
  }

  console.log('❌ No Loom embeds found');
  return null;
}

// ------------------------------------------------------------
// Bulk detection
// ------------------------------------------------------------
export function findAllLoomEmbeds() {
  const allEmbeds = [];
  const foundIds = new Set();

  // Iframes
  document.querySelectorAll('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"]').forEach(iframe => {
    const videoId = iframe.src.match(/(?:embed|share)\/([a-f0-9]{32})/)?.[1];
    if (videoId && !foundIds.has(videoId)) {
      allEmbeds.push({
        id: videoId,
        title: iframe.title || iframe.getAttribute('aria-label') || `Loom Video ${videoId}`,
        url: `https://www.loom.com/share/${videoId}`,
        embedSrc: iframe.src,
        element: iframe,
        platform: 'Loom',
        source: 'iframe_embed',
        pageUrl: window.location.href,
        pageTitle: document.title,
      });
      foundIds.add(videoId);
    }
  });

  // video[data-loom-video-id]
  document.querySelectorAll('video[data-loom-video-id]').forEach(video => {
    const rawId = video.getAttribute('data-loom-video-id');
    if (rawId && !foundIds.has(rawId)) {
      const canonical = canonicalizeLoomId(rawId);
      if (canonical) {
        allEmbeds.push({
          id: canonical,
          rawId,
          title: video.getAttribute('title') || video.getAttribute('aria-label') || `Loom Video ${canonical}`,
          url: `https://www.loom.com/share/${canonical}`,
          element: video,
          platform: 'Loom',
          source: 'video_element',
          pageUrl: window.location.href,
          pageTitle: document.title,
          thumbnail: video.poster || null,
        });
        foundIds.add(canonical);
      }
    }
  });

  // Links
  document.querySelectorAll('a[href*="loom.com/share/"]').forEach(link => {
    const videoId = link.href.match(/loom\.com\/share\/([a-f0-9]{32})/)?.[1];
    if (videoId && !foundIds.has(videoId)) {
      allEmbeds.push({
        id: videoId,
        title: link.textContent.trim() || link.getAttribute('aria-label') || `Loom Video ${videoId}`,
        url: link.href,
        element: link,
        platform: 'Loom',
        source: 'link',
        pageUrl: window.location.href,
        pageTitle: document.title,
      });
      foundIds.add(videoId);
    }
  });

  console.log(`✅ Found ${allEmbeds.length} Loom embeds total`);
  return allEmbeds;
}

// ------------------------------------------------------------
// Overlay Button Attachment
// ------------------------------------------------------------
function isEmbeddedInCirclePage() {
  try {
    const referrer = String(document.referrer || "");
    if (/(^https?:\/\/[^/]*\.?circle\.(?:so|com)\/)|\/c\/[^/]+\/sections\/\d+\/lessons\/\d+/i.test(referrer)) {
      return true;
    }
  } catch (_) {}

  try {
    const origins = Array.from(window.location.ancestorOrigins || []);
    if (origins.some((origin) => /(^https?:\/\/[^/]*\.?circle\.(?:so|com)$)/i.test(String(origin)))) {
      return true;
    }
  } catch (_) {}

  return false;
}

function removeLoomOverlayButtons() {
  try {
    document
      .querySelectorAll('div[data-skool-dl-btn]')
      .forEach((node) => node.remove());
  } catch (_) {}
}

function attachButtonToElement(element, info) {
  if (!element || !info || !info.url) return;
  if (element.dataset && element.dataset.skoolDlBtnAttached === 'true') return;
  try { element.dataset.skoolDlBtnAttached = 'true'; } catch (e) {}

  const container = document.createElement('div');
  container.setAttribute('data-skool-dl-btn', info.id || 'loom');
  container.style.setProperty('position', 'absolute', 'important');
  container.style.setProperty('top', '8px', 'important');
  container.style.setProperty('right', '8px', 'important');
  container.style.setProperty('left', 'auto', 'important');
  container.style.setProperty('bottom', 'auto', 'important');
  container.style.setProperty('z-index', '2147483647', 'important');
  container.style.setProperty('pointer-events', 'none', 'important');
  container.style.setProperty('display', 'block', 'important');
  container.style.setProperty('width', 'max-content', 'important');

  const btn = document.createElement('button');
  btn.textContent = 'Download';
  btn.title = info.title || 'Download video';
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
      chrome.runtime.sendMessage({ action: 'downloadVideo', url: info.url, videoInfo: info });
    } catch (err) {
      console.error('❌ Failed to trigger download:', err);
    }
  });
  container.appendChild(btn);

  const parent = element.parentElement;
  if (!parent) return;
  const computed = window.getComputedStyle(parent);
  if (computed.position === 'static') parent.style.position = 'relative';
  if (!element.id) { try { element.id = 'loom-el-' + Math.random().toString(36).slice(2,9); } catch (_) {} }
  const existing = parent.querySelector(`div[data-skool-dl-btn][data-for-element-id="${element.id}"]`);
  if (!existing) {
    container.setAttribute('data-for-element-id', element.id);
    parent.appendChild(container);
  }
}

export function attachLoomDownloadButtons() {
  if (/(?:^|\.)circle\.(?:so|com)$/i.test(location.hostname || "") || isEmbeddedInCirclePage()) {
    removeLoomOverlayButtons();
    return;
  }
  if (!hasLoomEmbedOnPage()) return;
  try {
    const embeds = findAllLoomEmbeds();
    const attached = new Set();
    for (const info of embeds) {
      if (info.element instanceof HTMLElement) {
        attachButtonToElement(info.element, info);
        attached.add(info.element);
      }
    }
    // Fallback for native containers / video elements not captured above
    document.querySelectorAll('.video-container video, .VideoLayersContainer video, video[id*="Loom"], video[class*="loom" i]').forEach(vid => {
      if (!(vid instanceof HTMLElement)) return;
      if (vid.dataset.skoolDlBtnAttached === 'true') return;
      const existing = embeds.find(e => e.element === vid);
      if (existing) {
        attachButtonToElement(vid, existing);
      } else {
        const rawId = vid.getAttribute('data-loom-video-id') || vid.id || 'loom-video';
        const canonical = canonicalizeLoomId(rawId) || rawId.replace(/[^a-f0-9]/gi,'');
        const info = {
          id: canonical,
          rawId,
          title: document.title || 'Loom Video',
          url: `https://www.loom.com/share/${canonical}`,
          element: vid,
          platform: 'Loom',
          source: 'video_container_fallback',
          pageUrl: window.location.href,
          pageTitle: document.title,
          thumbnail: vid.poster || null,
        };
        attachButtonToElement(vid, info);
      }
    });
  } catch (err) {
    console.warn('⚠️ Failed to attach Loom buttons:', err);
  }
}

// ------------------------------------------------------------
// Auto-init MutationObserver
// ------------------------------------------------------------
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  try {
    if (!window.__loomButtonsObserverAttached) {
      window.__loomButtonsObserverAttached = true;
      const init = () => { try { attachLoomDownloadButtons(); } catch (_) {} };
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
      else setTimeout(init, 300);

      const obs = new MutationObserver((mutations) => {
        let shouldAttach = false;
        for (const m of mutations) {
          if (m.type === 'childList' && m.addedNodes.length) {
            for (const node of m.addedNodes) {
              if (node.nodeType === Node.ELEMENT_NODE) {
                const el = node;
                if (
                  el.matches?.('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"], video[data-loom-video-id], .video-container video, video[id*="Loom"], video[class*="loom" i]') ||
                  el.querySelector?.('iframe[src*="loom.com/embed"], iframe[src*="loom.com/share"], video[data-loom-video-id], .video-container video, video[id*="Loom"], video[class*="loom" i]')
                ) { shouldAttach = true; break; }
              }
            }
          }
          if (shouldAttach) break;
        }
        if (shouldAttach) setTimeout(() => { try { attachLoomDownloadButtons(); } catch (_) {} }, 200);
      });
      try { obs.observe(document.body, { childList: true, subtree: true }); } catch (e) {
        document.addEventListener('DOMContentLoaded', () => { try { obs.observe(document.body, { childList: true, subtree: true }); } catch (_) {} }, { once: true });
      }
    }
  } catch (e) {
    // non-fatal
  }
}
