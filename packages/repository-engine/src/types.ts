import type { Framework, RepositoryLanguage } from "./contracts";

export type SymbolKind =
  "function" | "class" | "method" | "interface" | "type" | "enum" | "variable";
export type EvidenceConfidence = "verified" | "inferred";

export interface SourceFileInput {
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly content: string;
  readonly contentHash: string;
  readonly sizeBytes: number;
  readonly language: RepositoryLanguage;
  readonly lineCount: number;
}
export interface RepositoryManifest {
  readonly path: string;
  readonly dependencies: readonly string[];
  readonly contentHash?: string;
}
export interface RepositoryScan {
  readonly rootPath: string;
  readonly files: readonly SourceFileInput[];
  readonly manifests: readonly RepositoryManifest[];
  readonly projectDocuments: readonly ProjectDocument[];
  readonly excludedFileCount: number;
}
export interface ProjectDocument {
  readonly relativePath: string;
  readonly contentHash: string;
  readonly excerpt: string;
}
export interface RepositorySnapshotMeta {
  readonly snapshotId: string;
  readonly branch: string | null;
  readonly commitSha: string | null;
  readonly workingTreeHash: string;
  readonly indexedAt: string;
}
export interface ExtractedSymbol {
  readonly stableKey: string;
  readonly name: string;
  readonly qualifiedName: string;
  readonly kind: SymbolKind;
  readonly signature: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly exported: boolean;
}
export interface ExtractedDependency {
  readonly specifier: string;
  readonly targetRelativePath: string | null;
  readonly importedNames: readonly string[];
  readonly dependencyKind: "import" | "export" | "dynamic-import" | "require";
  readonly confidence: EvidenceConfidence;
}
export interface ExtractedEndpoint {
  readonly method: string;
  readonly path: string;
  readonly handlerName: string;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly framework: "nestjs" | "express";
  readonly confidence: EvidenceConfidence;
}
export interface ExtractedApiCall {
  readonly method: string;
  readonly path: string;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly clientName: string;
  readonly confidence: EvidenceConfidence;
}
export interface ExtractedRelation {
  readonly sourceKey: string;
  readonly targetKey: string | null;
  readonly targetName: string;
  readonly relation:
    "injects" | "calls" | "uses-model" | "renders" | "api-call";
  readonly confidence: EvidenceConfidence;
  readonly relativePath: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly evidence: string;
}
export interface AnalyzedSourceFile extends SourceFileInput {
  readonly symbols: readonly ExtractedSymbol[];
  readonly dependencies: readonly ExtractedDependency[];
  readonly endpoints: readonly ExtractedEndpoint[];
  readonly apiCalls: readonly ExtractedApiCall[];
  readonly relations: readonly ExtractedRelation[];
}
export interface AnalyzedRepository {
  readonly repositoryId: string;
  readonly snapshot: RepositorySnapshotMeta;
  readonly frameworks: readonly Framework[];
  readonly files: readonly AnalyzedSourceFile[];
  readonly excludedFileCount: number;
  readonly reusedFileVersionCount: number;
}
export interface RegisteredRepository {
  readonly repositoryId: string;
  readonly externalRepositoryId: string | null;
  readonly rootPath: string;
  readonly name: string;
  readonly frameworks: readonly Framework[];
}
