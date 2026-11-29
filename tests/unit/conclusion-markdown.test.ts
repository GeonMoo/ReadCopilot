import { describe, expect, it } from "vitest";
import { normalizeConclusionMath } from "../../src/views/conclusion-markdown";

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
