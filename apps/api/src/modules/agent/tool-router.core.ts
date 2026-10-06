/**
 * Routing logic for the two-tier tool surface.
 *
 * Deliberately free of any `ai` import: that package is ESM-only and cannot be
 * loaded by the CommonJS Jest transform, so keeping the logic here lets it be
 * unit-tested directly while `tool-router.ts` handles the SDK wiring.
 */

export const ROUTER_SEARCH_TOOL = 'search_tools';
export const ROUTER_INVOKE_TOOL = 'invoke_tool';

/** Structural shape of an AI SDK tool — all this module needs to know. */
export interface RoutableTool {
  description?: string;
  inputSchema?: unknown;
  execute?: (input: unknown, options: unknown) => unknown;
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
 * Failures are returned as values rather than thrown: the model can recover
 * from a returned error by searching again, whereas a thrown one ends the step.
 */
export async function invokeTool(
  allTools: RoutableToolSet,
  name: string,
  args: Record<string, unknown> | undefined,
  options: unknown,
): Promise<unknown> {
  const target = allTools[name];

  if (!target) {
    return {
      error: `Unknown tool "${name}". Use ${ROUTER_SEARCH_TOOL} to find the exact name.`,
    };
  }
  if (typeof target.execute !== 'function') {
    return { error: `Tool "${name}" is not executable.` };
  }

  try {
    return await target.execute(args ?? {}, options);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e), tool: name };
  }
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
