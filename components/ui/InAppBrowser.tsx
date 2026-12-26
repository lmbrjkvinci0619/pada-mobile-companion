import React, { useCallback, useMemo, useState } from "react";
import { View, ActivityIndicator, TouchableOpacity } from "react-native";
import { WebView } from "react-native-webview";
import { useColors } from "@/lib/tokens";
import { Body, EyebrowTight } from "@/components/ui";
import { openUrl } from "@/lib/urlUtils";
import { sanitizeWebUrl } from "./inAppBrowserUtils";
import { buildSnapshotHtml } from "./padaSnapshot";

export { sanitizeWebUrl, hostFromUrl } from "./inAppBrowserUtils";

interface InAppBrowserProps {
  url: string;
  /**
   * Server-sanitized snapshot content (pada-pages edge function). When set the
   * WebView renders this offline-capable HTML instead of fetching the live
   * page; links inside still navigate live inside the allowlist.
   */
  snapshotHtml?: string | null;
}

interface BrowserTheme {
  bg: string;
  surface: string;
  border: string;
  text: string;
  textSecondary: string;
  primary: string;
}

/**
 * Rewrites a pada.org page down to its main content column and restyles it
 * with the app's own typography and colours.
 */
function buildCoreContentScript(theme: BrowserTheme): string {
  const css = `
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: ${theme.bg} !important;
      color: ${theme.text} !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
      -webkit-text-size-adjust: 100%;
    }
    #pada-core-root {
      display: block !important;
      width: 100% !important;
      max-width: 100% !important;
      margin: 0 !important;
      padding: 16px 16px 48px 16px !important;
      background: ${theme.bg} !important;
      box-sizing: border-box !important;
    }
    #pada-core-root * {
      max-width: 100% !important;
      box-sizing: border-box !important;
    }
    #pada-core-root h1,
    #pada-core-root h2,
    #pada-core-root h3,
    #pada-core-root h4 {
      color: ${theme.text} !important;
      font-weight: 600 !important;
      line-height: 1.25 !important;
      margin: 20px 0 8px 0 !important;
    }
    #pada-core-root h1 { font-size: 26px !important; }
    #pada-core-root h2 { font-size: 20px !important; }
    #pada-core-root h3 { font-size: 17px !important; }
    #pada-core-root p,
    #pada-core-root li,
    #pada-core-root td,
    #pada-core-root th {
      color: ${theme.text} !important;
      font-size: 15px !important;
      line-height: 1.5 !important;
    }
    #pada-core-root a {
      color: ${theme.primary} !important;
      text-decoration: none !important;
    }
    #pada-core-root img {
      height: auto !important;
      border-radius: 4px !important;
    }
    #pada-core-root .hero-section,
    #pada-core-root .hero-image-background,
    #pada-core-root .cms-area,
    #pada-core-root .cms-slot {
      background: transparent !important;
      padding: 0 !important;
      margin: 0 0 12px 0 !important;
    }
    #pada-core-root .hero-image-background {
      min-height: 0 !important;
      background-size: cover !important;
      border-radius: 4px !important;
    }
    #pada-core-root table {
      width: 100% !important;
      border-collapse: collapse !important;
    }
    #pada-core-root th,
    #pada-core-root td {
      border-bottom: 1px solid ${theme.border} !important;
      padding: 8px 4px !important;
      text-align: left !important;
    }
    #pada-core-root hr {
      border: 0 !important;
      border-top: 1px solid ${theme.border} !important;
      margin: 20px 0 !important;
    }
    #pada-core-root .btn,
    #pada-core-root button {
      border-radius: 4px !important;
    }
    body.pada-core-only {
      overflow-x: hidden !important;
    }
  `;

  return `(function () {
  var THEME = ${JSON.stringify(theme)};
  var STYLE_ID = "pada-core-style";
  var ROOT_ID = "pada-core-root";

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = ${JSON.stringify(css)};
    (document.head || document.documentElement).appendChild(style);
  }

  function findCore() {
    return (
      document.querySelector("#content .main-content-inner") ||
      document.querySelector(".main-content-inner") ||
      document.querySelector("#content .main-content") ||
      document.querySelector("main#content") ||
      document.querySelector("#content") ||
      document.querySelector("main")
    );
  }

  function extract() {
    if (document.getElementById(ROOT_ID)) return;
    var source = findCore();
    if (!source) return;

    var root = document.createElement("div");
    root.id = ROOT_ID;
    while (source.firstChild) {
      root.appendChild(source.firstChild);
    }

    document.body.innerHTML = "";
    document.body.className = "pada-core-only";
    document.body.appendChild(root);
    injectStyle();
    if (window.__padaCoreObserver) {
      window.__padaCoreObserver.disconnect();
      window.__padaCoreObserver = null;
    }
  }

  function run() {
    injectStyle();
    extract();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", run);
  } else {
    run();
  }

  window.addEventListener("load", run);

  if (window.__padaCoreObserver) {
    window.__padaCoreObserver.disconnect();
  }
  window.__padaCoreObserver = new MutationObserver(function () {
    if (!document.getElementById(ROOT_ID)) extract();
  });
  window.__padaCoreObserver.observe(document.documentElement, { childList: true, subtree: true });
})();`;
}

export default function InAppBrowser({ url, snapshotHtml }: InAppBrowserProps) {
  const colors = useColors();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const safeUrl = useMemo(() => sanitizeWebUrl(url), [url]);

  /**
   * Keep the WebView pinned to allow-listed PADA hosts. Without this a link on
   * a page (or a redirect) could load any site inside the app chrome, where it
   * would inherit shared cookies and the injected script. Anything outside the
   * allowlist is handed to the OS browser instead.
   */
  const handleShouldStartLoad = useCallback(
    (request: { url: string; isTopFrame?: boolean }): boolean => {
      // Android only reports top-frame navigations, so an absent flag means the
      // navigation owns the whole view.
      const isTopFrame = request.isTopFrame !== false;
      if (!isTopFrame) {
        // Embeds (video, maps) stay on their HTTPS origin. They cannot replace
        // the page, and mixed content is refused separately.
        return /^https:/i.test(request.url) || request.url === "about:blank";
      }
      if (request.url === "about:blank") return true;
      if (sanitizeWebUrl(request.url)) return true;
      openUrl(request.url);
      return false;
    },
    [],
  );

  const theme = useMemo(
    () => ({
      bg: colors.bg,
      surface: colors.surface,
      border: colors.surfaceBorder,
      text: colors.txtPrimary,
      textSecondary: colors.txtSecondary,
      primary: colors.primary,
    }),
    [colors],
  );

  // Live pages are rewritten client-side; snapshots are already sanitized and
  // styled server-side, so we only wrap them in the app theme CSS.
  const injectedJavaScript = useMemo(() => buildCoreContentScript(theme), [theme]);
  const isSnapshot = typeof snapshotHtml === "string" && snapshotHtml.trim().length > 0;
  const snapshotSource = useMemo(() => {
    if (!isSnapshot) return null;
    const baseUrl = safeUrl || "https://pada.org/";
    return { html: buildSnapshotHtml(snapshotHtml as string, baseUrl, theme), baseUrl };
  }, [isSnapshot, snapshotHtml, safeUrl, theme]);

  if (!safeUrl) {
    return null;
  }

  if (loadError) {
    return (
      <View className="flex-1 items-center justify-center px-8 gap-3">
        <EyebrowTight tone="secondary" className="tracking-[0.16em] text-center">
          page failed to load
        </EyebrowTight>
        <Body tone="secondary" className="text-center">
          {loadError}
        </Body>
        <TouchableOpacity
          onPress={() => setLoadError(null)}
          accessibilityRole="button"
          accessibilityLabel="try again"
          className="mt-2 px-6 py-3"
          style={{ backgroundColor: colors.primary }}
        >
          <EyebrowTight tone="inverse">try again</EyebrowTight>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <View className="flex-1">
      <WebView
        source={snapshotSource ?? { uri: safeUrl }}
        originWhitelist={["https://*", "about:blank"]}
        startInLoadingState
        sharedCookiesEnabled={!isSnapshot}
        thirdPartyCookiesEnabled={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
        allowFileAccess={false}
        allowUniversalAccessFromFileURLs={false}
        mixedContentMode="never"
        onShouldStartLoadWithRequest={handleShouldStartLoad}
        injectedJavaScriptBeforeContentLoaded={isSnapshot ? undefined : injectedJavaScript}
        onLoadStart={() => {
          setLoading(true);
          setLoadError(null);
        }}
        onLoadEnd={() => setLoading(false)}
        onError={() => {
          setLoading(false);
          setLoadError("The page could not be loaded. Check your connection and try again.");
        }}
        onHttpError={(event) => {
          const status = event.nativeEvent.statusCode;
          if (status >= 400) {
            setLoading(false);
            setLoadError(`The page returned an error (HTTP ${status}).`);
          }
        }}
        style={{ flex: 1, backgroundColor: colors.bg }}
      />
      {loading && (
        <View className="absolute inset-x-0 top-0 h-14 items-center justify-center">
          <ActivityIndicator color={colors.primary} />
          <EyebrowTight tone="muted" className="mt-1 tracking-[0.16em]">
            loading page
          </EyebrowTight>
        </View>
      )}
    </View>
  );
}
