import { normalizePath, type Vault } from "obsidian";

const CONTENT_TAGS = new Set([
  "a", "abbr", "article", "b", "blockquote", "br", "caption", "cite", "code", "dd", "del", "div", "dl", "dt", "em",
  "figcaption", "figure", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "kbd", "li", "mark", "ol",
  "p", "pre", "q", "s", "samp", "section", "small", "span", "strong", "sub", "sup", "table", "tbody", "td",
  "tfoot", "th", "thead", "tr", "u", "ul"
]);
const MATH_NAMESPACE = "http://www.w3.org/1998/Math/MathML";
const MATH_TAGS = new Set([
  "math", "semantics", "mi", "mn", "mo", "ms", "mtext", "mrow", "mfrac", "msqrt", "mroot", "mstyle", "mspace",
  "msub", "msup", "msubsup", "mover", "munder", "munderover", "mtable", "mtr", "mtd", "mpadded", "mphantom", "menclose"
]);
const NON_READING_CONTENT = "aside, audio, base, button, canvas, dialog, embed, form, iframe, input, link, meta, nav, noscript, object, " +
  "script, select, style, svg, template, textarea, title, video, .katex-html, [hidden], [aria-hidden='true'], [role='dialog']";

function parseInertHtml(owner: Document, html: string): DocumentFragment {
  // Parse in the template's inert document and only render newly created, allowlisted nodes.
  const content = owner.createElement("template").content;
  const range = owner.createRange();
  range.selectNodeContents(content);
  return range.createContextualFragment(html);
}

export function htmlNamingEvidence(owner: Document, html: string) {
  const fragment = parseInertHtml(owner, html);
  const meta = (key: string) => Array.from(fragment.querySelectorAll(`meta[name="${key}" i], meta[property="${key}" i]`),
    (element) => element.getAttribute("content")?.trim()).filter((value): value is string => Boolean(value));
  const content = fragment.querySelector("main, [role='main']") ?? fragment.querySelector("article") ?? fragment;
  const title = meta("citation_title")[0] ?? meta("og:title")[0] ?? fragment.querySelector("title")?.textContent?.trim()
    ?? content.querySelector("h1")?.textContent?.trim();
  const citationAuthors = meta("citation_author");
  const author = citationAuthors.length ? citationAuthors : meta("author")[0] ?? meta("dc.creator")[0];
  const dates = ["citation_publication_date", "citation_date", "article:published_time", "dc.date", "date"].flatMap(meta);
  content.querySelectorAll(NON_READING_CONTENT).forEach((element) => element.remove());
  content.querySelectorAll("h1, h2, h3, p, li, pre, br").forEach((element) => element.after("\n"));
  return { title, author, dates, text: content.textContent ?? "" };
}

export function renderHtmlPreview(
  container: HTMLElement,
  html: string,
  vault: Vault,
  sourcePath: string,
  sourceUrl?: string
): void {
  const fragment = parseInertHtml(container.ownerDocument, html);
  const content = fragment.querySelector("main, [role='main']") ?? fragment;
  const folder = sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1);
  content.querySelectorAll(NON_READING_CONTENT).forEach((element) => element.remove());

  const append = (node: Node, parent: Element): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.append(node.textContent ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const element = node as Element;
    const tag = element.localName;
    if (element.namespaceURI === MATH_NAMESPACE) {
      if (!MATH_TAGS.has(tag)) return;
      const math = parent.ownerDocument.createElementNS(MATH_NAMESPACE, tag === "menclose" ? "mrow" : tag);
      for (const name of ["display", "accent", "accentunder", "mathvariant", "stretchy"]) {
        const value = element.getAttribute(name);
        if (value && /^[a-z-]+$/.test(value)) math.setAttribute(name, value);
      }
      if (tag === "math" && math.getAttribute("display") === "block") {
        const scroller = parent.ownerDocument.createElement("div");
        scroller.classList.add("pdf-agent-display-math");
        scroller.append(math);
        parent.append(scroller);
      } else {
        parent.append(math);
      }
      for (const child of Array.from(element.childNodes)) append(child, math);
      return;
    }
    const target = CONTENT_TAGS.has(tag) ? parent.ownerDocument.createElement(tag) : parent;
    if (target !== parent) parent.append(target);
    if (tag === "img") {
      const src = element.getAttribute("src")?.trim() ?? "";
      const safeSource = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(src)
        ? src
        : sourceUrl ? resolveRemoteHttpUrl(src, sourceUrl) : resolveImage(vault, folder, src);
      const alt = element.getAttribute("alt") ?? "";
      if (safeSource) {
        if (sourceUrl) target.setAttribute("referrerpolicy", "no-referrer");
        target.setAttribute("src", safeSource);
        target.setAttribute("alt", alt);
      } else {
        target.replaceWith(alt);
      }
    } else if (tag === "a") {
      const href = element.getAttribute("href")?.trim();
      const safeHref = href && (/^mailto:/i.test(href) ? href : sourceUrl ? resolveRemoteHttpUrl(href, sourceUrl) : href);
      if (safeHref && /^(?:https?:\/\/|mailto:)/i.test(safeHref)) {
        target.setAttribute("href", safeHref);
        target.setAttribute("target", "_blank");
        target.setAttribute("rel", "noopener noreferrer");
      }
    } else if (tag === "td" || tag === "th" || tag === "ol") {
      for (const name of tag === "ol" ? ["start"] : ["colspan", "rowspan"]) {
        const value = element.getAttribute(name);
        if (value && /^\d{1,3}$/.test(value)) target.setAttribute(name, value);
      }
    }
    for (const child of Array.from(element.childNodes)) append(child, target);
  };
  for (const child of Array.from(content.childNodes)) append(child, container);
}

export function resolveRemoteHttpUrl(value: string, sourceUrl: string): string | undefined {
  if (!value) return;
  try {
    const url = new URL(value, sourceUrl);
    if ((url.protocol === "http:" || url.protocol === "https:") && !url.username && !url.password) return url.href;
  } catch {
    return;
  }
}

function resolveImage(vault: Vault, folder: string, src: string): string | undefined {
  if (!src || /^(?:[a-z][\w+.-]*:|\/|\\)/i.test(src)) return;
  const path = normalizePath(folder + src);
  if (!/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(path)) return;
  const file = vault.getFileByPath(path);
  if (file) return vault.getResourcePath(file);
}
