import { describe, expect, it } from "vitest";
import { annotationSummary, conclusionExcerpt, normalizeConclusionMath } from "../../src/views/conclusion-markdown";

describe("Annotation summary", () => {
  it("uses the explicit summary and strips presentation markup", () => {
    const markdown = "**一句话摘要：** `HybridLink` 将隐状态反馈到输入层。下一句。\n\n正文内容。";
    expect(annotationSummary(markdown)).toBe("HybridLink 将隐状态反馈到输入层。");
    expect(annotationSummary("**一句话摘要：**“归一化”影响输入尺度。补充说明。\n\n后续分析。"))
      .toBe("“归一化”影响输入尺度。");
  });

  it("extracts the opening sentence from a legacy callout before its appendix", () => {
    const markdown = "> [!summary] 核心结论\n> **Eq. 5** links the states. The next sentence is longer.\n\n## Appendix\n\n> My note.";
    expect(annotationSummary(markdown)).toBe("Eq. 5 links the states.");
    expect(annotationSummary("## Source annotations\n- [[source]]\n\n## Appendix\n\n> My note.")).toBeUndefined();
  });

  it("uses the plain explanation in older structured conclusions", () => {
    const markdown = "## 意义与背景\n\n- **核心定位**：这张图讨论可靠性。\n- **主句直解**：两种模式共享生成流程。更多解释。";
    expect(annotationSummary(markdown)).toBe("两种模式共享生成流程。");
  });

  it("previews the first 200 characters of the conclusion body", () => {
    const body = "混合推理".repeat(60);
    expect(conclusionExcerpt(`**一句话摘要：** 摘要。\n\n## 机制\n\n**${body}**`)).toBe(body.slice(0, 200) + "…");
    expect(conclusionExcerpt("## 核心结论\n\n> 一句话。\n\n## Source annotations\n- [[source]]\n\n## Appendix\n> 我的笔记。"))
      .toBe("一句话。");
  });
});

describe("Conclusion Markdown math", () => {
  it("uses Obsidian delimiters for legacy inline and display LaTeX", () => {
    const inline = String.raw`f_\theta + \alpha_i^2 \leq \beta`;
    const block = String.raw`\frac{1}{n}\sum_{i=1}^{n} x_i + \int_0^\infty e^{-x}\,dx + \sqrt{x}`;
    const matrix = String.raw`\begin{bmatrix} a & b \\ c & d \end{bmatrix}`;
    const markdown = `**Backbone \\(${inline}\\)**\n\n\\[\n${block}\n${matrix}\n\\]`;
    expect(normalizeConclusionMath(markdown)).toBe(`**Backbone $${inline}$**\n\n$$\n${block}\n${matrix}\n$$`);
  });

  it("preserves native math, Markdown code, literal delimiters and incomplete formulas", () => {
    const markdown = [
      String.raw`$\alpha + \text{\(x\)}$ and \$5`,
      String.raw`$$\begin{bmatrix} a & b \\ c & d \end{bmatrix}$$`,
      "Inline ``" + String.raw`\(x\)` + "``",
      "",
      "~~~tex",
      String.raw`\[\gamma\]`,
      "~~~~",
      "",
      "```tex",
      String.raw`\(\beta\)`,
      "```",
      "",
      String.raw`    \(x\)`,
      "",
      String.raw`Escaped \\(x\\) and unmatched \(y`,
      String.raw`Escaped \\[1\\] and unmatched \[z`
    ].join("\n");
    expect(normalizeConclusionMath(markdown)).toBe(markdown);
  });
});
