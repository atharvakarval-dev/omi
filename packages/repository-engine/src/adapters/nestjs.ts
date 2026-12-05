import { Node } from "ts-morph";
import type { FrameworkAdapter, LanguageAdapter } from "./types";

const ROUTES: Record<string, string> = {
  Get: "GET",
  Post: "POST",
  Put: "PUT",
  Patch: "PATCH",
  Delete: "DELETE",
  Options: "OPTIONS",
  Head: "HEAD",
  All: "ALL",
};
export const nestFramework: FrameworkAdapter = {
  id: "nestjs",
  version: "1.0",
  detect: (dependencies, imports) =>
    dependencies.has("@nestjs/common") ||
    imports.some((item) => item.startsWith("@nestjs/")),
};
export const nestAdapter: LanguageAdapter = {
  frameworkAdapter: nestFramework,
  analyze({ sourceFile, input }) {
    const endpoints = [];
    const relations = [];
    for (const declaration of sourceFile.getClasses()) {
      const controller = declaration.getDecorator("Controller");
      if (controller) {
        const controllerPath = stringArgument(controller) ?? "";
        for (const method of declaration.getMethods()) {
          for (const decorator of method.getDecorators()) {
            const verb = ROUTES[decorator.getName()];
            if (!verb) continue;
            const routePath = stringArgument(decorator) ?? "";
            endpoints.push({
              method: verb,
              path: joinPath(controllerPath, routePath),
              handlerName: declaration.getName() + "." + method.getName(),
              relativePath: input.relativePath,
              startLine: decorator.getStartLineNumber(),
              endLine: method.getEndLineNumber(),
              framework: "nestjs" as const,
              confidence: "verified" as const,
            });
          }
        }
      }
      const constructor = declaration.getConstructors()[0];
      if (!constructor) continue;
      for (const parameter of constructor.getParameters()) {
        const typeName = parameter.getTypeNode()?.getText();
        if (!typeName) continue;
        const injected = parameter
          .getDecorators()
          .some((item) => item.getName() === "Inject");
        relations.push({
          sourceKey: "class:" + (declaration.getName() ?? "anonymous"),
          targetKey: null,
          targetName: typeName.replace(/<.*$/, ""),
          relation: "injects" as const,
          confidence: injected ? ("verified" as const) : ("inferred" as const),
          relativePath: input.relativePath,
          startLine: parameter.getStartLineNumber(),
          endLine: parameter.getEndLineNumber(),
          evidence: injected
            ? "NestJS @Inject constructor parameter."
            : "Constructor parameter has a statically declared provider type.",
        });
      }
    }
    return { endpoints, relations };
  },
};
function stringArgument(
  node: import("ts-morph").Decorator,
): string | undefined {
  const first = node.getArguments()[0];
  if (
    Node.isStringLiteral(first) ||
    Node.isNoSubstitutionTemplateLiteral(first)
  )
    return first.getLiteralValue();
  return undefined;
}
function joinPath(prefix: string, path: string): string {
  const parts = (prefix + "/" + path).split("/").filter(Boolean);
  return "/" + parts.join("/");
}
