import { Node, SyntaxKind } from "ts-morph";
import type { FrameworkAdapter, LanguageAdapter } from "./types";

const HTTP_METHODS = new Set([
  "get",
  "post",
  "put",
  "patch",
  "delete",
  "options",
  "head",
  "all",
]);
export const expressFramework: FrameworkAdapter = {
  id: "express",
  version: "1.0",
  detect: (dependencies, imports) =>
    dependencies.has("express") || imports.some((item) => item === "express"),
};
export const expressAdapter: LanguageAdapter = {
  frameworkAdapter: expressFramework,
  analyze({ sourceFile, input }) {
    const endpoints = [];
    for (const call of sourceFile.getDescendantsOfKind(
      SyntaxKind.CallExpression,
    )) {
      if (!Node.isCallExpression(call)) continue;
      const expression = call
        .getExpression()
        .asKind(SyntaxKind.PropertyAccessExpression);
      if (!expression) continue;
      const method = expression.getName().toLowerCase();
      if (!HTTP_METHODS.has(method)) continue;
      const owner = expression.getExpression().getText();
      if (!/^(app|router|server|api|expressRouter)$/.test(owner)) continue;
      const pathArg = call.getArguments()[0];
      if (
        !Node.isStringLiteral(pathArg) &&
        !Node.isNoSubstitutionTemplateLiteral(pathArg)
      )
        continue;
      const handler = call.getArguments()[1];
      const handlerName =
        handler && Node.isIdentifier(handler)
          ? handler.getText()
          : "inline-handler";
      endpoints.push({
        method: method === "all" ? "ALL" : method.toUpperCase(),
        path: pathArg.getLiteralValue(),
        handlerName,
        relativePath: input.relativePath,
        startLine: call.getStartLineNumber(),
        endLine: call.getEndLineNumber(),
        framework: "express" as const,
        confidence: "verified" as const,
      });
    }
    return { endpoints };
  },
};
