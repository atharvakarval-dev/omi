import { Node, SyntaxKind } from "ts-morph";
import type { FrameworkAdapter, LanguageAdapter } from "./types";

export const reactFramework: FrameworkAdapter = {
  id: "react",
  version: "1.0",
  detect: (dependencies, imports) =>
    dependencies.has("react") ||
    imports.some((item) => item === "react" || item.startsWith("react/")),
};
export const reactAdapter: LanguageAdapter = {
  frameworkAdapter: reactFramework,
  analyze({ sourceFile, input }) {
    const relations = [];
    for (const node of sourceFile.getDescendants()) {
      if (
        !Node.isJsxSelfClosingElement(node) &&
        !Node.isJsxOpeningElement(node)
      )
        continue;
      const tag = node.getTagNameNode();
      if (!Node.isIdentifier(tag)) continue;
      const name = tag.getText();
      if (!/^[A-Z]/.test(name)) continue;
      relations.push({
        sourceKey: "file:" + input.relativePath,
        targetKey: null,
        targetName: name,
        relation: "renders" as const,
        confidence: "inferred" as const,
        relativePath: input.relativePath,
        startLine: node.getStartLineNumber(),
        endLine: node.getEndLineNumber(),
        evidence: "JSX element references an uppercase component name.",
      });
    }
    return { relations };
  },
};
