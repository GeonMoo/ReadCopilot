import type { ContextDecision, ContextManifest } from "../domain/context-manifest";

const stages = {
  current: "当前标注", initial: "起始筛选", supplemental: "补充检索", profile: "阅读者 Profile", trail: "阅读轨迹"
};

export function referencesMarkdown(manifest: ContextManifest): string {
  return [
    "# 引用明细",
    "## 已采用",
    manifest.selected.map(formatDecision).join("\n") || "无记录。",
    "## 未采用",
    manifest.rejected.map(formatDecision).join("\n") || "无记录。"
  ].join("\n\n") + "\n";
}

function formatDecision(item: ContextDecision): string {
  const location = item.page !== undefined ? "p. " + item.page + " · "
    : item.paragraph !== undefined ? "第 " + item.paragraph + " 段 · "
      : item.textOffset !== undefined ? "字符位置 " + item.textOffset + " · " : "";
  const title = location + plainText(item.stage === "trail" && item.path ? item.path : item.annotationId);
  const path = item.path;
  const source = path && !/[\[\]|#^]/.test(path) ? "[[" + path + "|" + title + "]]" : title;
  const stage = item.stage ? stages[item.stage] + " · " : "";
  const score = item.stage ? "" : "（当时记录的分数 " + item.relevance.toFixed(2) + "）";
  return [
    "- " + source + " · " + stage + plainText(item.reason) + score,
    item.excerpt ? "  - 摘录：" + plainText(item.excerpt) : "",
    item.historicalExcerpt ? "  - 历史解读：" + plainText(item.historicalExcerpt) : ""
  ].filter(Boolean).join("\n");
}

function plainText(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[\\<>&$\x60*_[\]~!|]/g, "\\$&");
}
