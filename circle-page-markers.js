// Recognises a Circle community page on any domain, including white-label custom domains.
//
// Custom-domain communities (for example resources.learngrantwriting.org) serve Circle's app from
// their own host, so a hostname check misses them. The page itself still carries Circle markers that
// an extension content script can read from the DOM (window globals are not visible from the
// isolated world). Loaded as a content script before content-enhanced-modular.js; no permissions.
(function (root) {
  const CIRCLE_HOST = /(^|\.)circle\.(so|com)$/i;
  const LESSON_PATH = /^\/c\/[^/]+\/sections\/[^/]+\/lessons\/[^/?#]+/i;
  // Hosts that only a Circle-rendered page loads its own styles/scripts from.
  const ASSET_HOST = /^https?:\/\/(assets-v2|asset-pipeline|circle-compass-assets)\.circle\.so\//i;
  const INLINE_MARKER = /\b(CIRCLE_APP_VERSION|__CIRCLE_ASSET_HOST__|rspackChunkcircle)\b/;

  function detectCirclePage(doc, loc) {
    const reasons = [];
    try {
      const host = String(loc?.hostname || '');
      const path = String(loc?.pathname || '');
      if (CIRCLE_HOST.test(host)) reasons.push('circle-host');
      if (LESSON_PATH.test(path)) reasons.push('lesson-path');
      if (!doc || typeof doc.querySelectorAll !== 'function') return { isCircle: reasons.length > 0, reasons };

      const assetEls = doc.querySelectorAll('link[href], script[src]');
      for (const el of assetEls) {
        const url = el.getAttribute('href') || el.getAttribute('src') || '';
        if (ASSET_HOST.test(url)) { reasons.push('circle-asset-host'); break; }
      }
      for (const el of doc.querySelectorAll('script:not([src])')) {
        const text = String(el.textContent || '');
        if (text.length && INLINE_MARKER.test(text.slice(0, 20000))) { reasons.push('circle-inline-config'); break; }
      }
      if (doc.querySelector('[data-circle-space-id], [data-circle-space-group-id]')) reasons.push('circle-space-element');
    } catch (_) { /* best effort */ }
    return { isCircle: reasons.length > 0, reasons };
  }

  root.SerpCirclePageMarkers = { detectCirclePage };
})(typeof globalThis !== 'undefined' ? globalThis : this);
