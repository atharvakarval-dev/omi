import type { Framework } from "../contracts";
import type {
  ExtractedApiCall,
  ExtractedDependency,
  ExtractedEndpoint,
  ExtractedRelation,
  ExtractedSymbol,
  SourceFileInput,
} from "../types";
import type { SourceFile } from "ts-morph";

export interface FrameworkAdapter {
  readonly id: Framework;
  readonly version: "1.0";
  detect(
    dependencies: ReadonlySet<string>,
    imports: readonly string[],
  ): boolean;
}
export interface AdapterAnalysis {
  readonly symbols: readonly ExtractedSymbol[];
  readonly dependencies: readonly ExtractedDependency[];
  readonly endpoints: readonly ExtractedEndpoint[];
  readonly apiCalls: readonly ExtractedApiCall[];
  readonly relations: readonly ExtractedRelation[];
}
export interface AdapterContext {
  readonly sourceFile: SourceFile;
  readonly input: SourceFileInput;
  readonly importedNames: ReadonlyMap<string, string>;
  readonly resolveImport: (specifier: string) => string | null;
  readonly frameworks: readonly Framework[];
  readonly knownSymbolKeys: ReadonlySet<string>;
}
export interface LanguageAdapter {
  readonly frameworkAdapter: FrameworkAdapter;
  analyze(context: AdapterContext): Partial<AdapterAnalysis>;
}
