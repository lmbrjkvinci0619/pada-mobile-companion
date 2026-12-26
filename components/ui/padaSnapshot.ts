export interface SnapshotTheme {
  bg: string;
  surface: string;
  border: string;
  text: string;
  textSecondary: string;
  primary: string;
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Wraps a server-sanitized pada.org content snapshot into a self-contained
 * HTML document (plan §6.8 / §9): inline app CSS only, no remote CSS/JS/fonts,
 * images resolved against the page URL via `<base>`.
 */
export function buildSnapshotHtml(contentHtml: string, baseUrl: string, theme: SnapshotTheme): string {
  const css = `
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      background: ${theme.bg} !important;
      color: ${theme.text} !important;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
      -webkit-text-size-adjust: 100%;
    }
    body.pada-core-only { overflow-x: hidden !important; }
    #pada-core-root {
      display: block !important;
      width: 100% !important;
      max-width: 100% !important;
      margin: 0 !important;
      padding: 16px 16px 48px 16px !important;
      background: ${theme.bg} !important;
      box-sizing: border-box !important;
      overflow-wrap: anywhere;
    }
    #pada-core-root * { max-width: 100% !important; box-sizing: border-box !important; }
    #pada-core-root h1, #pada-core-root h2, #pada-core-root h3, #pada-core-root h4 {
      color: ${theme.text} !important;
      font-weight: 600 !important;
      line-height: 1.25 !important;
      margin: 20px 0 8px 0 !important;
    }
    #pada-core-root h1 { font-size: 26px !important; }
    #pada-core-root h2 { font-size: 20px !important; }
    #pada-core-root h3 { font-size: 17px !important; }
    #pada-core-root p, #pada-core-root li, #pada-core-root td, #pada-core-root th {
      color: ${theme.text} !important;
      font-size: 15px !important;
      line-height: 1.5 !important;
    }
    #pada-core-root a { color: ${theme.primary} !important; text-decoration: none !important; }
    #pada-core-root img { height: auto !important; border-radius: 4px !important; }
    #pada-core-root table { width: 100% !important; border-collapse: collapse !important; }
    #pada-core-root th, #pada-core-root td {
      border-bottom: 1px solid ${theme.border} !important;
      padding: 8px 4px !important;
      text-align: left !important;
    }
    #pada-core-root hr { border: 0 !important; border-top: 1px solid ${theme.border} !important; margin: 20px 0 !important; }
    #pada-core-root blockquote {
      margin: 12px 0 !important;
      padding: 8px 12px !important;
      border-left: 3px solid ${theme.primary} !important;
      background: ${theme.surface} !important;
      color: ${theme.textSecondary} !important;
    }
  `;

  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5">
<base href="${escapeAttr(baseUrl)}">
<style>${css}</style>
</head>
<body class="pada-core-only">
<div id="pada-core-root">${contentHtml}</div>
</body>
</html>`;
}
