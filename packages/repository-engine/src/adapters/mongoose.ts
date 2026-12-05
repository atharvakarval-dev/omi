import { Node } from "ts-morph";
import type { FrameworkAdapter, LanguageAdapter } from "./types";

export const mongooseFramework: FrameworkAdapter = {
  id: "mongoose",
  version: "1.0",
  detect: (dependencies, imports) =>
    dependencies.has("mongoose") || imports.some((item) => item === "mongoose"),
};
export const mongooseAdapter: LanguageAdapter = {
  frameworkAdapter: mongooseFramework,
  analyze({ sourceFile, input }) {
    const relations = [];
    for (const declaration of sourceFile.getVariableDeclarations()) {
      const initializer = declaration.getInitializer();
      if (!initializer || !Node.isCallExpression(initializer)) continue;
      const expression = initializer.getExpression();
      const callee = expression.getText();
      if (!/(^|\.)(model)$/.test(callee)) continue;
      const args = initializer.getArguments();
      const modelName =
        args[0] &&
        (Node.isStringLiteral(args[0]) ||
          Node.isNoSubstitutionTemplateLiteral(args[0]))
          ? args[0].getLiteralValue()
          : declaration.getName();
      const schemaName = args[1]?.getText() ?? "unknown-schema";
      relations.push({
        sourceKey: "variable:" + declaration.getName(),
        targetKey: null,
        targetName: schemaName,
        relation: "uses-model" as const,
        confidence: "verified" as const,
        relativePath: input.relativePath,
        startLine: initializer.getStartLineNumber(),
        endLine: initializer.getEndLineNumber(),
        evidence:
          "Mongoose model " +
          modelName +
          " is constructed with " +
          schemaName +
          ".",
      });
    }
    return { relations };
  },
};
