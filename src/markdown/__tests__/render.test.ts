import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../Markdown";

const html = (source: string, toggle = false) =>
  renderToStaticMarkup(createElement(Markdown, { source, ...(toggle ? { onToggleTask: () => {} } : {}) }));

describe("Markdown renderer", () => {
  it("renders the subset as elements, headings from h3 down", () => {
    const out = html("# Title\n## Sub\n#### Deep\n\n**b** *i* ~~s~~ `c`\n\n- a\n  1. n\n\n> q\n\n---\n\n```js\nx < y\n```");
    expect(out).toContain('<h3 class="text-lg font-semibold pt-1">Title</h3>');
    expect(out).toContain("<h4");
    expect(out).toContain("<h6");
    expect(out).not.toMatch(/<h[12][ >]/);
    expect(out).toContain('<strong class="font-semibold">b</strong>');
    expect(out).toContain("<em>i</em>");
    expect(out).toContain("<del");
    expect(out).toMatch(/<code class="[^"]*">c<\/code>/);
    expect(out).toMatch(/<ul[^>]*><li>.*<ol[^>]*>/s);
    expect(out).toContain("<blockquote");
    expect(out).toContain("<hr");
    expect(out).toContain('<code data-lang="js">x &lt; y</code>');
  });

  it("opens links in a new tab without opener or referrer", () => {
    expect(html("[Season](https://example.com)")).toContain(
      '<a href="https://example.com" target="_blank" rel="noopener noreferrer"',
    );
  });

  it("never emits HTML from the source or an unsafe link", () => {
    const out = html(
      '<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[x](javascript:alert(1)) <javascript:alert(2)>\n\n[y](data:text/html,hi)',
    );
    expect(out).not.toContain("<script");
    expect(out).not.toContain("<img");
    expect(out).not.toMatch(/href="(?!https?:|mailto:)/);
    expect(out).not.toContain("<a ");
    expect(out).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("renders task items as checkboxes named by their text, enabled only with a toggle handler", () => {
    const locked = html("- [ ] Buy *milk*\n- [x] Done");
    expect(locked).toContain('role="checkbox" aria-checked="false" aria-label="Buy milk" disabled=""');
    expect(locked).toContain('role="checkbox" aria-checked="true" aria-label="Done" disabled=""');
    expect(locked).toContain('data-task-line="1"');
    const editable = html("- [ ] Buy milk", true);
    expect(editable).toContain('role="checkbox" aria-checked="false" aria-label="Buy milk" class=');
    expect(editable).not.toContain("disabled=");
  });
});
