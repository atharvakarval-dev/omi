import type { AssistantExecution, AssistantIntent } from "@omi/contracts";

const rules: ReadonlyArray<readonly [AssistantIntent, RegExp]> = [
  [
    "CONVERSATION",
    /^(?:(?:hi|hey|hello|good (?:morning|afternoon|evening)(?:[, ]+omi)?|(?:hi|hey|hello)[, ]+omi|thanks(?:[, ]+omi)?|thank you(?:[, ]+omi)?)[!., ]*)$/i,
  ],
  [
    "PROJECT_OVERVIEW",
    /\b(?:what (?:is|does) (?:this|the|our) (?:project|repo(?:sitory)?|app)(?:\s+(?:about|do))?|(?:tell me about|describe|introduce|summari[sz]e|give me an overview of|walk me through) (?:this|the|our) (?:project|repo(?:sitory)?|app))\b/i,
  ],
  [
    "MEETING_ACTION_EXTRACTION",
    /\b(?:extract|list|identify|turn|pull out)\b[^.?!]{0,120}\b(?:action items|tasks|follow-ups)\b[^.?!]{0,120}\b(?:meeting|transcript|discussion|notes)\b|\b(?:meeting|transcript)\b[^.?!]{0,120}\b(?:action items|tasks)\b/i,
  ],
  [
    "MEETING_SUMMARY",
    /\b(?:summari[sz]e|recap|summary of)\b[^.?!]{0,100}\b(?:meeting|transcript|discussion|call)\b/i,
  ],
  [
    "MEETING_QUESTION",
    /^(?:what|who|when|which|why|did|was|were)\b[^.?!]{0,100}\b(?:discuss|discussed|meeting|transcript|decide|decided)\b/i,
  ],
  [
    "IMPLEMENTATION_PLANNING",
    /^(?:(?:please\s+)?(?:plan|propose|draft|outline)\b|(?:how (?:should|could|would|can)\b[^.?!]{0,80}\b(?:migrate|implement|add|fix|change|build|deploy))|(?:create|write|give me|design) (?:an? |the )?(?:implementation |migration )?plan\b)/i,
  ],
  [
    "ARCHITECTURE_ANALYSIS",
    /\b(?:architecture|architectural|system design|module boundaries)\b/i,
  ],
  [
    "SECURITY_AUDIT",
    /^(?:please\s+)?(?:security audit|audit\b[^.?!]{0,80}\bsecurity|review\b[^.?!]{0,80}\bsecurity)\b/i,
  ],
  ["CODE_REVIEW", /^(?:please\s+)?(?:review|critique|assess)\b/i],
  [
    "DEBUGGING",
    /^(?:please\s+)?(?:debug|investigate|diagnose|find (?:the )?root cause)\b|^why\b[^.?!]{0,120}\b(?:fail\w*|broken|crash\w*|error|slow|timeout)\b/i,
  ],
  [
    "CODE_SEARCH",
    /^(?:please\s+)?(?:find|locate|search for|show me where)\b|^where\b[^.?!]{0,100}\b(?:defined|implemented|called|used)\b/i,
  ],
  [
    "CODE_EXPLANATION",
    /^(?:(?:please\s+)?(?:explain|walk me through)|how does)\b[^.?!]{0,120}\b(?:code|function|class|method|module|handler|component|endpoint|route|query)\b/i,
  ],
  [
    "REPOSITORY_QA",
    /^(?:what|how|where|which|does|is|are|why)\b[^.?!]{0,120}\b(?:we (?:use|using)|this (?:repo|project|app|codebase|file)|the (?:repo|codebase))\b/i,
  ],
];

export function routeIntent(
  message: string,
  hasMeeting = false,
): AssistantIntent | undefined {
  const normalized = message.trim().replace(/^(?:omi[, :]\s*)/i, "");
  const readOnly =
    /\b(?:do not|don't|without|never)\s+(?:(?:run|execut|modif|edit|implement|chang|delet|writ)\w*)\b|\b(?:read.only|analysis only)\b/i.test(
      normalized,
    );
  const action =
    /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:implement|fix|change|edit|modify|refactor|rename|remove|delete|add|update|apply|run|execute|start|stop)\b/i.test(
      normalized,
    );
  if (action && !readOnly) {
    if (
      /\b(?:and then|then run|across (?:both|all|multiple)|from the meeting)\b/i.test(
        normalized,
      )
    )
      return "MULTI_STEP_AGENT_TASK";
    return /^(?:please\s+)?(?:(?:can|could) you\s+)?(?:run|execute|start|stop)\b/i.test(
      normalized,
    )
      ? "COMMAND_EXECUTION"
      : "CODE_MODIFICATION";
  }
  if (action && readOnly) return "DEBUGGING";
  const matched = rules.find(([, pattern]) => pattern.test(normalized))?.[0];
  return matched ?? (hasMeeting ? "MEETING_QUESTION" : undefined);
}

export function executionPolicy(
  intent: AssistantIntent,
  repositoryCount: number,
): Pick<
  AssistantExecution,
  "intent" | "strategy" | "planning" | "retrieval" | "complexity"
> {
  const decision = (
    strategy: AssistantExecution["strategy"],
    retrieval: AssistantExecution["retrieval"],
    complexity: AssistantExecution["complexity"] = "simple",
  ) => ({
    intent,
    strategy,
    retrieval,
    complexity,
    planning: strategy === "planning",
  });
  switch (intent) {
    case "CONVERSATION":
    case "GENERAL_QUESTION":
      return decision("conversation", "none");
    case "PROJECT_OVERVIEW":
      return decision("overview", "project_profile");
    case "IMPLEMENTATION_PLANNING":
      return decision(
        "planning",
        "scoped_index",
        repositoryCount > 1 ? "complex" : "standard",
      );
    case "CODE_MODIFICATION":
    case "COMMAND_EXECUTION":
    case "MULTI_STEP_AGENT_TASK":
      return decision(
        "execution",
        "none",
        intent === "MULTI_STEP_AGENT_TASK" ? "complex" : "simple",
      );
    case "MEETING_SUMMARY":
    case "MEETING_QUESTION":
    case "MEETING_ACTION_EXTRACTION":
      return decision("meeting", "transcript");
    case "DEBUGGING":
    case "ARCHITECTURE_ANALYSIS":
      return decision("investigation", "scoped_index", "standard");
    case "CODE_REVIEW":
    case "SECURITY_AUDIT":
      return decision("review", "scoped_index", "standard");
    default:
      return decision("repository", "scoped_index");
  }
}
