import * as ts from "typescript";
import {
  Node,
  Project,
  SyntaxKind,
  type Expression,
  type SourceFile,
} from "ts-morph";
import { dirname, relative, resolve, sep } from "node:path";
import { realpathSync } from "node:fs";
import type { Framework } from "./contracts";
import type {
  AnalyzedSourceFile,
  ExtractedDependency,
  SourceFileInput,
} from "./types";
import type { RepositoryManifest } from "./types";
import { applyAdapters, detectFrameworks } from "./adapters";

export interface AstAnalysis {
  readonly frameworks: readonly Framework[];
  readonly files: readonly AnalyzedSourceFile[];
}

export function analyzeRepositorySources(
  rootPath: string,
  files: readonly SourceFileInput[],
  manifests: readonly RepositoryManifest[],
): AstAnalysis {
  const options = readCompilerOptions(rootPath);
  const project = new Project({
    compilerOptions: {
      ...options,
      allowJs: true,
      checkJs: false,
      noResolve: false,
    },
    skipAddingFilesFromTsConfig: true,
  });
  for (const file of files) project.addSourceFileAtPath(file.absolutePath);
  const sourceFiles = project.getSourceFiles();
  const availablePaths = new Set(
    sourceFiles.map((file) => canonical(file.getFilePath())),
  );
  const allImports = sourceFiles.flatMap((sourceFile) => [
    ...sourceFile
      .getImportDeclarations()
      .map((item) => item.getModuleSpecifierValue()),
    ...sourceFile
      .getExportDeclarations()
      .map((item) => item.getModuleSpecifierValue())
      .filter((item): item is string => Boolean(item)),
  ]);
  const frameworks = detectFrameworks(manifests, files, allImports);
  const byPath = new Map(
    files.map((file) => [canonical(file.absolutePath), file]),
  );
  const analyzed = sourceFiles.map((sourceFile) => {
    const input = byPath.get(canonical(sourceFile.getFilePath()));
    if (!input)
      throw new Error("AST input escaped the repository source allowlist.");
    const dependencies = extractDependencies(
      rootPath,
      sourceFile,
      options,
      availablePaths,
    );
    const result = applyAdapters(
      input,
      sourceFile,
      frameworks,
      dependencies,
      allImports,
    );
    const calls = extractApiCalls(sourceFile, input);
    const relations = extractCallsAndModels(sourceFile, input, result.symbols);
    return {
      ...result,
      apiCalls: [...result.apiCalls, ...calls],
      relations: [...result.relations, ...relations],
    };
  });
  return { frameworks, files: analyzed };
}

function readCompilerOptions(rootPath: string): ts.CompilerOptions {
  const configPath = ts.findConfigFile(
    rootPath,
    ts.sys.fileExists,
    "tsconfig.json",
  );
  if (!configPath)
    return {
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      allowJs: true,
      baseUrl: rootPath,
    };
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error)
    return {
      target: ts.ScriptTarget.ES2022,
      moduleResolution: ts.ModuleResolutionKind.Node10,
      allowJs: true,
      baseUrl: rootPath,
    };
  const parsed = ts.parseJsonConfigFileContent(
    config.config,
    ts.sys,
    dirname(configPath),
    undefined,
    configPath,
  );
  return { ...parsed.options, allowJs: true, noResolve: false };
}

function extractDependencies(
  rootPath: string,
  source: SourceFile,
  compilerOptions: ts.CompilerOptions,
  availablePaths: ReadonlySet<string>,
): ExtractedDependency[] {
  const result: ExtractedDependency[] = [];
  const add = (
    specifier: string,
    dependencyKind: ExtractedDependency["dependencyKind"],
    names: readonly string[],
  ) => {
    const resolution = ts.resolveModuleName(
      specifier,
      source.getFilePath(),
      compilerOptions,
      ts.sys,
    ).resolvedModule;
    let targetRelativePath: string | null = null;
    if (resolution?.resolvedFileName) {
      const target = canonical(resolution.resolvedFileName);
      if (availablePaths.has(target)) {
        const relativePath = relative(rootPath, target).split(sep).join("/");
        if (isSafeLocalPath(relativePath)) targetRelativePath = relativePath;
      }
    }
    result.push({
      specifier,
      targetRelativePath,
      importedNames: names,
      dependencyKind,
      confidence: targetRelativePath ? "verified" : "inferred",
    });
  };
  for (const declaration of source.getImportDeclarations()) {
    const names: string[] = [];
    if (declaration.getDefaultImport())
      names.push(declaration.getDefaultImport()!.getText());
    if (declaration.getNamespaceImport())
      names.push(declaration.getNamespaceImport()!.getText());
    names.push(
      ...declaration
        .getNamedImports()
        .map((item) => item.getAliasNode()?.getText() ?? item.getName()),
    );
    add(declaration.getModuleSpecifierValue(), "import", names);
  }
  for (const declaration of source.getExportDeclarations()) {
    const specifier = declaration.getModuleSpecifierValue();
    if (specifier)
      add(
        specifier,
        "export",
        declaration
          .getNamedExports()
          .map((item) => item.getAliasNode()?.getText() ?? item.getName()),
      );
  }
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expression = call.getExpression();
    if (expression.getKind() === SyntaxKind.ImportKeyword) {
      const argument = call.getArguments()[0];
      if (
        argument &&
        (Node.isStringLiteral(argument) ||
          Node.isNoSubstitutionTemplateLiteral(argument))
      )
        add(argument.getLiteralValue(), "dynamic-import", []);
    } else if (
      Node.isIdentifier(expression) &&
      expression.getText() === "require"
    ) {
      const argument = call.getArguments()[0];
      if (argument && Node.isStringLiteral(argument))
        add(argument.getLiteralValue(), "require", []);
    }
  }
  return result;
}

function extractApiCalls(
  source: SourceFile,
  input: SourceFileInput,
): AnalyzedSourceFile["apiCalls"] {
  const result: AnalyzedSourceFile["apiCalls"][number][] = [];
  const verbs = new Set([
    "get",
    "post",
    "put",
    "patch",
    "delete",
    "options",
    "head",
  ]);
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expression = call.getExpression();
    let method = "";
    let clientName = "";
    let pathArgument: Expression | undefined;
    let confidence: "verified" | "inferred" = "inferred";
    if (Node.isIdentifier(expression) && expression.getText() === "fetch") {
      const first = call.getArguments()[0];
      if (!first) continue;
      const options = call.getArguments()[1];
      method = "GET";
      if (options && Node.isObjectLiteralExpression(options)) {
        const verb = options.getProperty("method");
        if (verb && Node.isPropertyAssignment(verb)) {
          const initializer = verb.getInitializer();
          if (initializer && Node.isStringLiteral(initializer))
            method = initializer.getLiteralValue().toUpperCase();
        }
      }
      pathArgument =
        first.asKind(SyntaxKind.StringLiteral) ??
        first.asKind(SyntaxKind.NoSubstitutionTemplateLiteral);
      clientName = "fetch";
      confidence = "verified";
    } else if (
      expression.asKind(SyntaxKind.PropertyAccessExpression) &&
      verbs.has(
        expression
          .asKind(SyntaxKind.PropertyAccessExpression)!
          .getName()
          .toLowerCase(),
      )
    ) {
      const access = expression.asKind(SyntaxKind.PropertyAccessExpression)!;
      const owner = access.getExpression().getText();
      if (/^(app|router|server|api|expressRouter)$/.test(owner)) continue;
      method = access.getName().toUpperCase();
      const argument = call.getArguments()[0];
      pathArgument =
        argument?.asKind(SyntaxKind.StringLiteral) ??
        argument?.asKind(SyntaxKind.NoSubstitutionTemplateLiteral);
      clientName = access.getExpression().getText();
      confidence =
        clientName === "axios" || clientName === "http"
          ? "verified"
          : "inferred";
    }
    if (!pathArgument) continue;
    const path =
      pathArgument.asKind(SyntaxKind.StringLiteral)?.getLiteralValue() ??
      pathArgument.getText().slice(1, -1);
    if (!path.startsWith("/") && !/^https?:\/\//i.test(path)) continue;
    result.push({
      method,
      path,
      relativePath: input.relativePath,
      startLine: call.getStartLineNumber(),
      endLine: call.getEndLineNumber(),
      clientName,
      confidence,
    });
  }
  return result;
}

function extractCallsAndModels(
  source: SourceFile,
  input: SourceFileInput,
  symbols: AnalyzedSourceFile["symbols"],
): AnalyzedSourceFile["relations"] {
  const result: AnalyzedSourceFile["relations"][number][] = [];
  const symbolByName = new Map(symbols.map((item) => [item.name, item]));
  const injected = new Map<string, string>();
  for (const declaration of source.getClasses()) {
    const constructor = declaration.getConstructors()[0];
    if (constructor) {
      for (const parameter of constructor.getParameters()) {
        const typeName = parameter.getTypeNode()?.getText();
        if (typeName)
          injected.set(parameter.getName(), typeName.replace(/<.*$/, ""));
      }
    }
  }
  for (const call of source.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expression = call.getExpression();
    const access = expression.asKind(SyntaxKind.PropertyAccessExpression);
    const receiverAccess = access
      ?.getExpression()
      .asKind(SyntaxKind.PropertyAccessExpression);
    if (access && receiverAccess) {
      const receiver = receiverAccess.getExpression().getText();
      if (receiver === "this" && injected.has(receiverAccess.getName())) {
        const targetName = injected.get(receiverAccess.getName())!;
        result.push({
          sourceKey: "file:" + input.relativePath,
          targetKey: symbolByName.get(targetName)?.stableKey ?? null,
          targetName,
          relation: "calls",
          confidence: symbolByName.has(targetName) ? "verified" : "inferred",
          relativePath: input.relativePath,
          startLine: call.getStartLineNumber(),
          endLine: call.getEndLineNumber(),
          evidence:
            "Call through a constructor-injected property with static provider type " +
            targetName +
            ".",
        });
      }
    }
    if (
      access &&
      access.getName() === "model" &&
      access.getExpression().getText() === "mongoose"
    ) {
      const model = call.getArguments()[0];
      if (model && Node.isStringLiteral(model)) {
        result.push({
          sourceKey: "file:" + input.relativePath,
          targetKey: null,
          targetName: model.getLiteralValue(),
          relation: "uses-model",
          confidence: "verified",
          relativePath: input.relativePath,
          startLine: call.getStartLineNumber(),
          endLine: call.getEndLineNumber(),
          evidence: "mongoose.model registers this model name.",
        });
      }
    }
  }
  return result;
}

function canonical(filePath: string): string {
  const normalized = resolve(filePath);
  try {
    return realpathSync.native(normalized).toLowerCase();
  } catch {
    return normalized.toLowerCase();
  }
}
function isSafeLocalPath(path: string): boolean {
  return !path.startsWith("../") && path !== ".." && !path.startsWith("/");
}
