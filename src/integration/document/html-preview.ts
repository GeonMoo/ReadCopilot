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

export function renderHtmlPreview(container: HTMLElement, html: string, vault: Vault, sourcePath: string): void {
  // Template contents stay inert while the reading view is built from allowed elements.
  const template = container.ownerDocument.createElement("template");
  template.innerHTML = html;
  const content = template.content.querySelector("main, [role='main']") ?? template.content;
  const folder = sourcePath.slice(0, sourcePath.lastIndexOf("/") + 1);
  content.querySelectorAll(
    "aside, audio, base, button, canvas, dialog, embed, form, iframe, input, link, meta, nav, noscript, object, " +
    "script, select, style, svg, template, textarea, title, video, .katex-html, [hidden], [aria-hidden='true'], [role='dialog']"
  ).forEach((element) => element.remove());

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
      const src = element.getAttribute("src") ?? "";
      const local = resolveImage(vault, folder, src);
      const safeSource = /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/=\s]+$/i.test(src) ? src : local;
      const alt = element.getAttribute("alt") ?? "";
      if (safeSource) {
        target.setAttribute("src", safeSource);
        target.setAttribute("alt", alt);
      } else {
        target.replaceWith(alt);
      }
    } else if (tag === "a") {
      const href = element.getAttribute("href")?.trim();
      if (href && /^(?:https?:\/\/|mailto:)/i.test(href)) {
        target.setAttribute("href", href);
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

function resolveImage(vault: Vault, folder: string, src: string): string | undefined {
  if (!src || /^(?:[a-z][\w+.-]*:|\/|\\)/i.test(src)) return;
  const path = normalizePath(folder + src);
  if (!/\.(?:png|jpe?g|gif|webp|avif|bmp)$/i.test(path)) return;
  const file = vault.getFileByPath(path);
  if (file) return vault.getResourcePath(file);
}
