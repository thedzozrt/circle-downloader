// site-config.js
// Centralized configuration for SERP Circle Downloader extension: brand colors and service endpoints

(function () {
  const SiteConfig = {
    SITE_NAME: "Circle",
    POPUP_TITLE: "Circle Video Downloader",
    // Public product page for one-time purchase and product information.
    PRODUCT_URL: "https://serp.ly/circle-downloader",
    // Popup update notifier (GitHub releases)
    UPDATE_CHECK: {
      enabled: true,
      provider: "github-releases",
      repoOwner: "serpapps",
      repoName: "circle-downloader",
      checkIntervalMs: 6 * 60 * 60 * 1000,
      requestTimeoutMs: 8000,
      releaseApiUrl: "https://api.github.com/repos/serpapps/circle-downloader/releases/latest",
      releasePageUrl: "https://github.com/serpapps/circle-downloader/releases/latest"
    },
    // Logging level: 'none' | 'error' | 'warn' | 'log' | 'debug'
    LOG_LEVEL: "error",
    // Mirror content/popup logs into background console
    LOG_MIRROR_TO_BG: true,
    // Brand colors used across popup and in-page UI
    COLORS: {
      brandAccent: "#506CF0",
      brandAccentHover: "#162DAD",
      bgDark: "#1b1b1b",
      bgDarker: "#2a2a2a",
      borderDark: "#333",
      inputBorder: "#555",
      textPrimary: "#ffffff",
      textMuted: "#999999",
      textSubtle: "#cccccc",
      success: "#4caf50",
      error: "#f44336",
      info: "#2196f3",
      lightBg: "#ffffff",
      lightBorder: "#e9ecef",
      lightMutedText: "#6c757d",
      lightPanelBg: "#f8f9fa",
      lightMutedText2: "#95a5a6",
      darkTextStrong: "#2c3e50"
    },
  };

  function toCssVarName(colorKey = "") {
    return String(colorKey)
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .replace(/_/g, "-")
      .toLowerCase();
  }

  function applyThemeVariables(doc = typeof document !== "undefined" ? document : null, colors = SiteConfig.COLORS, styleId = "site-theme-vars") {
    if (!doc) return;
    try {
      if (doc.getElementById(styleId)) return;
      const styleElement = doc.createElement("style");
      styleElement.id = styleId;
      const cssVars = Object.entries(colors || {})
        .filter(([, value]) => value !== undefined && value !== null && String(value) !== "")
        .map(([key, value]) => `--${toCssVarName(key)}:${String(value)};`)
        .join("\n        ");
      styleElement.textContent = `:root{\n        ${cssVars}\n      }`;
      (doc.head || doc.documentElement).appendChild(styleElement);
    } catch {}
  }

  try { globalThis.SiteConfig = SiteConfig; } catch {}

  try { if (typeof document !== "undefined") applyThemeVariables(document, SiteConfig.COLORS, "circle-downloader-theme-vars"); } catch {}
  try { globalThis.applySiteThemeVariables = applyThemeVariables; } catch {}
  try { globalThis.applySkoolThemeVariables = applyThemeVariables; } catch {}
  try { applyThemeVariables(); } catch {}
})();
