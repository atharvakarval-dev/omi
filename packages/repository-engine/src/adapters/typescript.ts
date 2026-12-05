import { Node, SyntaxKind } from "ts-morph";
import type { FrameworkAdapter, LanguageAdapter } from "./types";

export const typescriptFramework: FrameworkAdapter = {
  id: "typescript",
  version: "1.0",
  detect: (_dependencies, imports) =>
    imports.some((item) => item.endsWith(".ts") || item.endsWith(".tsx")),
};

export const typescriptAdapter: LanguageAdapter = {
  frameworkAdapter: typescriptFramework,
  analyze({ sourceFile }) {
    const symbols = new Map<string, ReturnType<typeof makeSymbol>>();
    const add = (
      node: import("ts-morph").Node,
      name: string,
      kind: ReturnType<typeof makeSymbol>["kind"],
      exported: boolean,
      container = "",
    ) => {
      if (!name) return;
      const qualifiedName = container ? container + "." + name : name;
      const stableKey = kind + ":" + qualifiedName;
      if (symbols.has(stableKey)) return;
      const source = node.getText().split(/\r?\n/)[0].slice(0, 500);
      symbols.set(
        stableKey,
        makeSymbol(
          stableKey,
          name,
          qualifiedName,
          kind,
          source,
          node.getStartLineNumber(),
          node.getEndLineNumber(),
          exported,
        ),
      );
    };

    for (const node of sourceFile.getDescendants()) {
      if (Node.isFunctionDeclaration(node) && node.getName()) {
        add(node, node.getName()!, "function", node.isExported());
      } else if (Node.isClassDeclaration(node) && node.getName()) {
        add(node, node.getName()!, "class", node.isExported());
      } else if (Node.isInterfaceDeclaration(node)) {
        add(node, node.getName(), "interface", node.isExported());
      } else if (Node.isTypeAliasDeclaration(node)) {
        add(node, node.getName(), "type", node.isExported());
      } else if (Node.isEnumDeclaration(node)) {
        add(node, node.getName(), "enum", node.isExported());
      } else if (Node.isMethodDeclaration(node) && node.getNameNode()) {
        const owner =
          node.getParentIfKind(SyntaxKind.ClassDeclaration)?.getName() ??
          node.getParentIfKind(SyntaxKind.InterfaceDeclaration)?.getName() ??
          "anonymous";
        add(node, node.getName(), "method", false, owner);
      } else if (
        Node.isVariableDeclaration(node) &&
        node.getInitializer() &&
        (Node.isArrowFunction(node.getInitializer()!) ||
          Node.isFunctionExpression(node.getInitializer()!))
      ) {
        const statement = node
          .getParentIfKind(SyntaxKind.VariableDeclarationList)
          ?.getParentIfKind(SyntaxKind.VariableStatement);
        add(node, node.getName(), "variable", statement?.isExported() ?? false);
      }
    }
    return { symbols: [...symbols.values()] };
  },
};

function makeSymbol(
  stableKey: string,
  name: string,
  qualifiedName: string,
  kind:
    | "function"
    | "class"
    | "method"
    | "interface"
    | "type"
    | "enum"
    | "variable",
  signature: string,
  startLine: number,
  endLine: number,
  exported: boolean,
) {
  return {
    stableKey,
    name,
    qualifiedName,
    kind,
    signature,
    startLine,
    endLine,
    exported,
  };
}
