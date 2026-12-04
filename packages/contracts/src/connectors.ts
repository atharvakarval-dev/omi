export type ConnectorCategory =
  | "capture"
  | "ide"
  | "repository"
  | "transcription"
  | "vision"
  | "embedding"
  | "reasoning"
  | "output";

export interface ConnectorManifest {
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly category: ConnectorCategory;
  readonly capabilities: readonly string[];
  readonly permissions: readonly string[];
  readonly platforms?: readonly string[];
}

export interface Disposable {
  dispose(): void | Promise<void>;
}

export interface ConnectorContext {
  readonly installationId: string;
  readonly workspaceId: string;
  readonly dataDirectory: string;
  readonly logger: ConnectorLogger;
}

export interface ConnectorLogger {
  info(message: string, attributes?: Record<string, unknown>): void;
  warn(message: string, attributes?: Record<string, unknown>): void;
  error(message: string, attributes?: Record<string, unknown>): void;
}

export interface Connector {
  readonly manifest: ConnectorManifest;
  initialize(context: ConnectorContext): Promise<void>;
  dispose(): Promise<void>;
}

export interface IDEContextSnapshot {
  readonly workspaceId: string;
  readonly repositoryId: string;
  readonly occurredAt: string;
  readonly activeFile?: string;
  readonly activeSymbol?: string;
  readonly git?: {
    readonly branch: string;
    readonly commitSha: string;
    readonly isDirty: boolean;
  };
  readonly selection?: {
    readonly startLine: number;
    readonly endLine: number;
    readonly text: string;
  };
}

export interface IDEConnector extends Connector {
  getCurrentContext(): Promise<IDEContextSnapshot | undefined>;
  subscribe(listener: (snapshot: IDEContextSnapshot) => void): Disposable;
}

export interface RepositorySnapshot {
  readonly repositoryId: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly indexedAt: string;
  readonly fileCount: number;
}

export interface RepositoryConnector extends Connector {
  discover(): Promise<
    readonly { id: string; name: string; rootPath: string }[]
  >;
  getSnapshot(repositoryId: string): Promise<RepositorySnapshot>;
  getFileEvidence(reference: {
    repositoryId: string;
    filePath: string;
    symbol?: string;
  }): Promise<unknown>;
}

export interface TranscriptionProvider extends Connector {
  transcribe(input: {
    artifactId: string;
    mediaType: string;
    language?: string;
  }): Promise<{
    text: string;
    segments: readonly {
      text: string;
      startMs: number;
      endMs: number;
      speakerId?: string;
    }[];
  }>;
}

export interface VisionProvider extends Connector {
  analyzeImage(input: {
    artifactId: string;
    mediaType: string;
    repositoryContext?: IDEContextSnapshot;
  }): Promise<{
    description: string;
    extractedText: string;
    keyElements: readonly string[];
  }>;
}

export interface EmbeddingProvider extends Connector {
  embed(input: readonly string[]): Promise<readonly (readonly number[])[]>;
}

export interface ReasoningProvider extends Connector {
  generateChangeProposal(input: {
    requirement: string;
    evidence: readonly unknown[];
  }): Promise<unknown>;
}
