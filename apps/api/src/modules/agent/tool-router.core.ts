/**
 * Routing logic for the two-tier tool surface.
 *
 * Deliberately free of any `ai` import: that package is ESM-only and cannot be
 * loaded by the CommonJS Jest transform, so keeping the logic here lets it be
 * unit-tested directly while `tool-router.ts` handles the SDK wiring.
 */

export const ROUTER_SEARCH_TOOL = 'search_tools';
export const ROUTER_INVOKE_TOOL = 'invoke_tool';

/**
 * The AI SDK's schema validator, structurally (`zodSchema(...)` provides it).
 * Kept structural so this module stays free of the ESM-only `ai` import.
 */
export type SchemaValidation =
  { success: true; value: unknown } | { success: false; error: unknown };

export interface ValidatingSchema {
  validate?: (
    value: unknown,
  ) => SchemaValidation | PromiseLike<SchemaValidation>;
}

/** Structural shape of an AI SDK tool — all this module needs to know. */
export interface RoutableTool {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: unknown, options: unknown) => unknown;
}

/** One validation problem, as the model is told about it. */
export interface ArgumentIssue {
  path: string;
  message: string;
}

/** At most this many issues go back to the model; enough to self-correct. */
const MAX_ISSUES = 10;

function validatorOf(
  inputSchema: unknown,
): ValidatingSchema['validate'] | undefined {
  if (!inputSchema || typeof inputSchema !== 'object') return undefined;
  const schema = inputSchema as ValidatingSchema;
  if (typeof schema.validate !== 'function') return undefined;
  return (value: unknown) => schema.validate(value);
}

/** Zod-style `issues` flattened to `path: message`, or one generic line. */
export function describeIssues(error: unknown): ArgumentIssue[] {
  const issues =
    error && typeof error === 'object'
      ? (error as { issues?: unknown }).issues
      : undefined;
  if (!Array.isArray(issues) || issues.length === 0) {
    return [
      {
        path: '',
        message:
          error instanceof Error && error.message
            ? error.message.slice(0, 300)
            : 'The arguments do not match the tool schema.',
      },
    ];
  }
  return (issues as unknown[]).slice(0, MAX_ISSUES).map((issue) => {
    const i = (issue ?? {}) as { path?: unknown; message?: unknown };
    const path = Array.isArray(i.path) ? i.path.map(String).join('.') : '';
    const message = typeof i.message === 'string' ? i.message : 'Invalid value';
    return { path, message };
  });
}

export type RoutableToolSet = Record<string, RoutableTool>;

/** Extract a describable JSON schema from a tool's inputSchema. */
export function describeSchema(inputSchema: unknown): unknown {
  if (!inputSchema || typeof inputSchema !== 'object') return undefined;
  const s = inputSchema as Record<string, unknown>;
  // `jsonSchema()` wrappers expose the raw schema under `jsonSchema`; MCP
  // tools discovered at runtime arrive this way. Plain JSON schemas already
  // have the right shape.
  if (s.jsonSchema && typeof s.jsonSchema === 'object') return s.jsonSchema;
  if (s.type || s.properties) return s;
  return undefined;
}

/** Tokens worth matching on — drops noise words common to most tool names. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(
      (t) => t.length > 2 && !['the', 'and', 'for', 'get', 'all'].includes(t),
    );
}

export interface ToolMatch {
  name: string;
  description: string;
  inputSchema: unknown;
  callableDirectly: boolean;
}

export interface SearchResult {
  query: string;
  matches: ToolMatch[];
  hint?: string;
}

export function searchTools(
  allTools: RoutableToolSet,
  directNames: Set<string>,
  query: string,
  limit = 8,
): SearchResult {
  const terms = tokenize(query);
  const scored: { name: string; description: string; score: number }[] = [];

  for (const [name, def] of Object.entries(allTools)) {
    const description = def.description ?? '';
    const haystack = `${name} ${description}`.toLowerCase();
    const nameTokens = tokenize(name);

    let score = 0;
    for (const term of terms) {
      // A hit in the name beats one in the prose.
      if (nameTokens.some((t) => t === term)) score += 10;
      else if (nameTokens.some((t) => t.includes(term) || term.includes(t)))
        score += 5;
      else if (haystack.includes(term)) score += 2;
    }

    if (score > 0) scored.push({ name, description, score });
  }

  const matches = scored
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, limit)
    .map((m) => ({
      name: m.name,
      description: m.description,
      inputSchema: describeSchema(allTools[m.name].inputSchema),
      callableDirectly: directNames.has(m.name),
    }));

  return {
    query,
    matches,
    ...(matches.length === 0 && {
      hint: 'No tools matched. Try broader or different wording.',
    }),
  };
}

/**
 * Run a tool by name on behalf of the router.
 *
 * The inner tool's own input schema is applied first (AI-05, BE-AI-13). The AI
 * SDK validates only the *outer* `invoke_tool`, whose `arguments` is a free
 * record, so without this a routed call reached the handler with whatever the
 * model typed: `list-customers {limit: 100000}` past a `.max(100)`, a negative
 * payment amount past `.min(0.01)`, and no defaults applied. The parsed value
 * — defaults included — is what the handler receives. A tool without a
 * validator is refused rather than run unchecked: every tool the assistant
 * builds has one, so a missing validator is a wiring fault, not a tool.
 *
 * An unknown tool and invalid arguments come back as values, so the model can
 * search again or fix its arguments within the same turn. A tool that
 * *throws* is rethrown (AI-29): the SDK then records `output-error` and the UI
 * shows the step as failed, instead of a "successful" call whose result says
 * it went wrong — which also put a failed write in the audit trail as done.
 */
export async function invokeTool(
  allTools: RoutableToolSet,
  name: string,
  args: Record<string, unknown> | undefined,
  options: unknown,
): Promise<unknown> {
  const target = Object.prototype.hasOwnProperty.call(allTools, name)
    ? allTools[name]
    : undefined;

  if (!target) {
    return {
      error: `Unknown tool "${name}". Use ${ROUTER_SEARCH_TOOL} to find the exact name.`,
    };
  }
  if (typeof target.execute !== 'function') {
    return { error: `Tool "${name}" is not executable.` };
  }

  const validate = validatorOf(target.inputSchema);
  if (!validate) {
    return {
      error: `Tool "${name}" has no input schema to check its arguments against, so it was not run.`,
      tool: name,
    };
  }

  const checked = await validate(args ?? {});
  // `'error' in` rather than `!success`: the API compiles without
  // strictNullChecks, where a boolean discriminant does not narrow.
  if ('error' in checked) {
    return {
      error: `Invalid arguments for "${name}". Fix them to match the input schema from ${ROUTER_SEARCH_TOOL} and try again.`,
      tool: name,
      issues: describeIssues(checked.error),
    };
  }

  return target.execute(checked.value, options);
}

/**
 * The tool a call will actually run.
 *
 * Routed calls arrive as `invoke_tool` with the real target in the input, so
 * an approval check reading only the outer name would wave through a refund or
 * a cancellation. Resolving the inner name keeps the destructive gate honest
 * regardless of which path the model took.
 */
export function resolveEffectiveToolName(
  toolName: string,
  input: unknown,
): string {
  if (toolName !== ROUTER_INVOKE_TOOL) return toolName;
  if (input && typeof input === 'object') {
    const inner = (input as { name?: unknown }).name;
    if (typeof inner === 'string' && inner.length) return inner;
  }
  // Unknown target — fall back to the router's own name, which is not in the
  // destructive list, so the caller should treat this case conservatively.
  return toolName;
}

/**
 * The arguments a call will actually run with.
 *
 * The counterpart to `resolveEffectiveToolName`. A routed call's real input is
 * nested under `arguments`, so anything describing the call to a human — the
 * approval card's consequence line, the audit row — has to unwrap it or it
 * ends up describing the router instead of the refund.
 */
export function resolveEffectiveToolInput(
  toolName: string,
  input: unknown,
): unknown {
  if (toolName !== ROUTER_INVOKE_TOOL) return input;
  if (input && typeof input === 'object') {
    const args = (input as { arguments?: unknown }).arguments;
    if (args && typeof args === 'object' && !Array.isArray(args)) return args;
    // A routed call with no arguments is still a call on the inner tool, so
    // an empty object is the honest answer — not the router's own input.
    return {};
  }
  return input;
}
