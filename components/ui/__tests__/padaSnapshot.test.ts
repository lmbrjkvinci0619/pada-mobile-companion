import { buildSnapshotHtml, type SnapshotTheme } from "@/components/ui/padaSnapshot";

const theme: SnapshotTheme = {
  bg: "#0b0f14",
  surface: "#111827",
  border: "#1f2937",
  text: "#f9fafb",
  textSecondary: "#9ca3af",
  primary: "#22c55e",
};

describe("buildSnapshotHtml", () => {
  it("wraps sanitized content in a self-contained themed document", () => {
    const html = buildSnapshotHtml("<h1>About PADA</h1><p>Hello</p>", "https://pada.org/about", theme);

    expect(html).toMatch(/^<!doctype html>/i);
    expect(html).toContain('<meta name="viewport"');
    expect(html).toContain('<base href="https://pada.org/about">');
    expect(html).toContain("<style>");
    expect(html).toContain("#pada-core-root");
    expect(html).toContain(`background: ${theme.bg} !important;`);
    expect(html).toContain(`color: ${theme.primary} !important;`);
    expect(html).toContain('<div id="pada-core-root"><h1>About PADA</h1><p>Hello</p></div>');
  });

  it("does not reference remote stylesheets, scripts, fonts or network imports", () => {
    const html = buildSnapshotHtml("<p>Body</p>", "https://pada.org/about", theme);
    const withoutBase = html.replace(/<base [^>]*>/i, "");

    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/<link/i);
    expect(withoutBase).not.toMatch(/@import/i);
    expect(withoutBase).not.toMatch(/@font-face/i);
    expect(withoutBase).not.toMatch(/url\(/i);
    expect(withoutBase).not.toMatch(/https?:\/\//i);
  });

  it("escapes the base URL so it cannot break out of the base tag", () => {
    const html = buildSnapshotHtml(
      "<p>ok</p>",
      'https://pada.org/e/x"><script>alert(1)</script>',
      theme,
    );

    expect(html).toContain(
      '<base href="https://pada.org/e/x&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">',
    );
    expect(html).not.toMatch(/<script>alert/);
  });
});
