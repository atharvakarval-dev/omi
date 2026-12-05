export interface EvaluationCase {
  readonly id: string;
  readonly discussion: string;
  readonly repositoryAliases: readonly string[];
  readonly expectedFilePaths: readonly string[];
  readonly tags: readonly string[];
}
export const EVALUATION_DATASET_VERSION = "1.0" as const;
/** Small starter dataset. Expand with manually adjudicated discussions before making quality claims. */
export const STARTER_EVALUATION_DATASET: readonly EvaluationCase[] = [
  {
    id: "pagination-cross-repo",
    discussion:
      "Add server-side pagination to the users page and request twenty records per page.",
    repositoryAliases: ["react-app", "express-app"],
    expectedFilePaths: ["src/App.tsx", "src/api.ts", "src/server.js"],
    tags: ["cross-repository", "api"],
  },
  {
    id: "users-filter",
    discussion:
      "Add a category filter to the users list and pass it through the existing users endpoint.",
    repositoryAliases: ["react-app", "nestjs-app"],
    expectedFilePaths: [
      "src/App.tsx",
      "src/api.ts",
      "src/users.controller.ts",
      "src/users.service.ts",
    ],
    tags: ["cross-repository", "filter"],
  },
  {
    id: "unknown-billing",
    discussion: "Add a billing export endpoint for quarterly invoices.",
    repositoryAliases: ["react-app", "nestjs-app"],
    expectedFilePaths: [],
    tags: ["insufficient-context", "negative"],
  },
  {
    id: "auth-session",
    discussion:
      "Show a session expiry warning before the current login session ends.",
    repositoryAliases: ["react-app", "nestjs-app"],
    expectedFilePaths: ["src/App.tsx", "src/users.controller.ts"],
    tags: ["ambiguous"],
  },
  {
    id: "service-update",
    discussion:
      "Change the user service to return the full user record for a selected ID.",
    repositoryAliases: ["nestjs-app"],
    expectedFilePaths: ["src/users.controller.ts", "src/users.service.ts"],
    tags: ["backend-only"],
  },
];
