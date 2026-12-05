import type { Framework } from "../contracts";
import type {
  RepositoryManifest,
  SourceFileInput,
  AnalyzedSourceFile,
} from "../types";
import { expressAdapter, expressFramework } from "./express";
import { mongooseAdapter, mongooseFramework } from "./mongoose";
import { nestAdapter, nestFramework } from "./nestjs";
import { reactAdapter, reactFramework } from "./react";
import { typescriptAdapter, typescriptFramework } from "./typescript";

export const frameworkAdapters = [
  typescriptAdapter,
  reactAdapter,
  nestAdapter,
  expressAdapter,
  mongooseAdapter,
] as const;

export function detectFrameworks(
  manifests: readonly RepositoryManifest[],
  files: readonly SourceFileInput[],
  imports: readonly string[],
): Framework[] {
  const dependencies = new Set(
    manifests.flatMap((manifest) => manifest.dependencies),
  );
  const found: Framework[] = [];
  if (files.some((file) => file.language === "typescript"))
    found.push("typescript");
  for (const adapter of [
    reactFramework,
    nestFramework,
    expressFramework,
    mongooseFramework,
  ]) {
    if (adapter.detect(dependencies, imports) && !found.includes(adapter.id))
      found.push(adapter.id);
  }
  return found;
}

export function applyAdapters(
  input: SourceFileInput,
  sourceFile: import("ts-morph").SourceFile,
  frameworks: readonly Framework[],
  dependencies: AnalyzedSourceFile["dependencies"],
  imports: readonly string[],
): AnalyzedSourceFile {
  const importedNames = new Map<string, string>();
  for (const declaration of sourceFile.getImportDeclarations()) {
    const source = declaration.getModuleSpecifierValue();
    for (const specifier of declaration.getNamedImports())
      importedNames.set(specifier.getName(), source);
    const defaultImport = declaration.getDefaultImport();
    if (defaultImport) importedNames.set(defaultImport.getText(), source);
    const namespaceImport = declaration.getNamespaceImport();
    if (namespaceImport) importedNames.set(namespaceImport.getText(), source);
  }
  const context = {
    sourceFile,
    input,
    importedNames,
    resolveImport: (_specifier: string) => null,
    frameworks,
    knownSymbolKeys: new Set<string>(),
  };
  const base = typescriptAdapter.analyze(context);
  const endpoints: AnalyzedSourceFile["endpoints"][number][] = [];
  const apiCalls: AnalyzedSourceFile["apiCalls"][number][] = [];
  const relations: AnalyzedSourceFile["relations"][number][] = [];
  for (const adapter of frameworkAdapters) {
    if (
      adapter === typescriptAdapter ||
      (adapter.frameworkAdapter.id !== "typescript" &&
        !frameworks.includes(adapter.frameworkAdapter.id))
    )
      continue;
    const result = adapter.analyze(context);
    endpoints.push(...(result.endpoints ?? []));
    apiCalls.push(...(result.apiCalls ?? []));
    relations.push(...(result.relations ?? []));
  }
  return {
    ...input,
    symbols: base.symbols ?? [],
    dependencies,
    endpoints,
    apiCalls,
    relations,
  };
}
