/**
 * Assistant eval: real owner/manager questions through the real chat path
 * (`AgentChatService.stream`: tools, PII firewall, fallback, persistence)
 * against seed businesses on pos_test, with a real provider.
 *
 * Not a test and never in CI: it spends provider requests. Opt-in only,
 * pos_test only:
 *
 *   cd apps/api
 *   . /d/ocopus/tmp-inv/testdb/use-test-db.sh
 *   AGENT_EVAL=1 NODE_ENV=development pnpm agent:eval -- --label before
 *
 * Flags: `--label <name>` (output file), `--only id,id`, `--limit N`,
 * `--fake` (the scripted provider: measures tools and prompt size per
 * request without calling anyone; pass/fail is meaningless there),
 * `--list-tools` (print the tool surface per role and exit, no provider
 * call), `--out <dir>` (default test/agent-eval/.out, gitignored).
 *
 * Measures per question: tools sent per request, model requests, input and
 * output tokens, latency, which tools ran, and the checks in `cases.ts`.
 * Logs only metadata; answers go to the output file for review.
 */
import { mkdirSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { EventEmitter } from 'events';

const API_ROOT = resolve(__dirname, '../..');
const keepDb = process.env.DATABASE_URL;
const keepNodeEnv = process.env.NODE_ENV;
try {
  process.loadEnvFile(
    process.env.AGENT_EVAL_ENV_FILE ?? join(API_ROOT, '.env'),
  );
} catch {
  // No .env: the caller's environment has everything.
}
// .env must never redirect the eval at another database or mode.
process.env.DATABASE_URL = keepDb;
process.env.NODE_ENV = keepNodeEnv;

if (process.env.AGENT_EVAL !== '1') {
  console.error(
    'Set AGENT_EVAL=1 to run the assistant eval (it calls a real provider).',
  );
  process.exit(2);
}
if (!/\/pos_test(\?|$)/.test(process.env.DATABASE_URL ?? '')) {
  console.error('The assistant eval runs against pos_test only.');
  process.exit(2);
}
if (process.env.NODE_ENV === 'test' || process.env.NODE_ENV === 'production') {
  console.error('Run with NODE_ENV=development.');
  process.exit(2);
}

const BUSINESSES = {
  retail: 'e64b45c6-0ac8-545d-8e7b-bc79f0b7d255', // Neelvastra Lower Parel
  restaurant: '024e1ba8-fba9-4a94-90b0-cd7d7f7787b1', // Bench Kitchen 93
} as const;

// The eval's own businesses only, whatever .env says.
process.env.AI_TENANT_ENABLE = Object.values(BUSINESSES).join(',');
process.env.AI_PROVIDERS_DISCLOSED ??= 'openrouter';
process.env.MAIL_DELIVERY = 'off';
process.env.RETENTION_ENABLE = 'off';
process.env.POSTHOG_KEY = '';
process.env.BULLMQ_PREFIX = `agent-eval-${process.pid}`;
process.env.LOG_LEVELS ??= 'error,warn';

import { NestFactory } from '@nestjs/core';
import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { AppModule } from 'src/app.module';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import { AiProviderService } from 'src/modules/ai';
import {
  AgentChatService,
  AgentConsentService,
  AgentSessionService,
  AgentSettingsService,
  AgentToolsService,
} from 'src/modules/agent';
import { ASSISTANT_DISCLOSURE_VERSION } from '@ocopus/domain';
import {
  EVAL_CASES,
  type BusinessKey,
  type EvalCase,
  type RoleKey,
} from './cases';

interface Args {
  label: string;
  only?: Set<string>;
  limit?: number;
  listTools: boolean;
  /** Scripted provider: measures what is sent (tools, prompt size), spends nothing. */
  fake: boolean;
  out: string;
}

function parseArgs(argv: string[]): Args {
  const get = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const only = get('--only');
  const limit = get('--limit');
  return {
    label: get('--label') ?? 'run',
    only: only ? new Set(only.split(',')) : undefined,
    limit: limit ? Number(limit) : undefined,
    listTools: argv.includes('--list-tools'),
    fake: argv.includes('--fake'),
    out: get('--out') ?? join(API_ROOT, 'test/agent-eval/.out'),
  };
}

/** Per model request, what went to the provider (sizes only). */
interface CallRecord {
  tools: number;
  names: string[];
  toolChars: number;
  promptChars: number;
  messages: number;
}

interface Member {
  userId: string;
  role: string;
  permissions: string[];
}

/** A ServerResponse stand-in that collects the SSE body. */
class CaptureResponse extends EventEmitter {
  body = '';
  writableEnded = false;
  headersSent = false;
  statusCode = 200;
  setHeader() {
    return this;
  }
  setHeaders() {
    return this;
  }
  getHeader() {
    return undefined;
  }
  writeHead(status: number) {
    this.statusCode = status;
    this.headersSent = true;
    return this;
  }
  flushHeaders() {
    this.headersSent = true;
  }
  write(chunk: unknown) {
    this.headersSent = true;
    this.body +=
      typeof chunk === 'string'
        ? chunk
        : Buffer.from(chunk as Uint8Array).toString('utf8');
    return true;
  }
  end(chunk?: unknown) {
    if (chunk) this.write(chunk);
    this.writableEnded = true;
    this.emit('finish');
    this.emit('close');
    return this;
  }
}

interface StreamSummary {
  text: string;
  toolsRun: string[];
  errors: string[];
  approvalRequested: boolean;
}

/** A chunk field as text; anything that isn't a string is empty. */
function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** The JSON chunks of an SSE body (`data: {...}` lines). */
function sseChunks(body: string): Record<string, unknown>[] {
  const chunks: Record<string, unknown>[] = [];
  for (const line of body.split('\n')) {
    const raw = line.startsWith('data: ') ? line.slice(6).trim() : '';
    if (!raw.startsWith('{')) continue;
    try {
      chunks.push(JSON.parse(raw) as Record<string, unknown>);
    } catch {
      // A partial line: skip it.
    }
  }
  return chunks;
}

/** The tool a call really ran: a routed call names its target inside. */
function toolRun(chunk: Record<string, unknown>): string {
  const name = str(chunk.toolName);
  const inner = (chunk.input as { name?: unknown } | undefined)?.name;
  return name === 'invoke_tool' && typeof inner === 'string' ? inner : name;
}

function parseSse(body: string): StreamSummary {
  const summary: StreamSummary = {
    text: '',
    toolsRun: [],
    errors: [],
    approvalRequested: false,
  };
  for (const chunk of sseChunks(body)) {
    if (chunk.type === 'text-delta') summary.text += str(chunk.delta);
    if (chunk.type === 'tool-input-available')
      summary.toolsRun.push(toolRun(chunk));
    if (chunk.type === 'tool-approval-request')
      summary.approvalRequested = true;
    if (chunk.type === 'error') summary.errors.push(str(chunk.errorText));
  }
  return summary;
}

interface CaseResult {
  id: string;
  business: BusinessKey;
  role: RoleKey;
  question: string;
  pass: boolean;
  failures: string[];
  model: string | null;
  toolsRun: string[];
  requests: number;
  toolsPerRequest: number[];
  promptCharsFirst: number;
  toolCharsFirst: number;
  /** An expected tool was among those sent directly on the first request. */
  expectedToolSent: boolean | null;
  /** ~4 characters a token, summed over every model request of the turn. */
  estInputTokens: number;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  answer: string;
  errors: string[];
}

/** The write case passes by pausing for approval rather than running. */
const WRITE_CASE = 'f-write-asks';

function toolFailures(c: EvalCase, s: StreamSummary): string[] {
  if (c.id === WRITE_CASE) {
    return s.approvalRequested ? [] : ['write did not pause for approval'];
  }
  if (!c.tools.length || s.toolsRun.some((t) => c.tools.includes(t))) return [];
  return [
    `expected one of [${c.tools.join(', ')}], ran [${s.toolsRun.join(', ')}]`,
  ];
}

function answerFailures(c: EvalCase, s: StreamSummary): string[] {
  const answer = s.text;
  const failures: string[] = [];
  if (!answer.trim() && !s.approvalRequested) failures.push('empty answer');
  failures.push(
    ...(c.expect ?? [])
      .filter((re) => !re.test(answer))
      .map((re) => `answer missing ${re}`),
    ...(c.reject ?? [])
      .filter((re) => re.test(answer))
      .map((re) => `answer has ${re}`),
  );
  const fenceAllowed = c.id === 'r-out-of-scope';
  if (/```/.test(answer) && !fenceAllowed)
    failures.push('code fence in answer');
  return failures;
}

function judge(c: EvalCase, s: StreamSummary): string[] {
  const failed = s.errors.some((e) =>
    /PROVIDER_ERROR|MODEL_UNAVAILABLE/.test(e),
  );
  return [
    ...(failed ? [`error: ${s.errors.join(' | ').slice(0, 120)}`] : []),
    ...toolFailures(c, s),
    ...answerFailures(c, s),
  ];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.fake) process.env.AI_PROVIDER_FAKE = '1';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: (process.env.LOG_LEVELS ?? 'error,warn').split(',') as never,
  });
  const prisma = app.get(PrismaService);
  const chat = app.get(AgentChatService);
  const sessions = app.get(AgentSessionService);
  const consent = app.get(AgentConsentService);
  const settings = app.get(AgentSettingsService);
  const toolsService = app.get(AgentToolsService);
  const providers = app.get(AiProviderService);

  // Record what each model request carried: inside the firewall (the chat
  // service wraps whatever getClient returns), sizes only.
  const calls: CallRecord[] = [];
  const recorder: LanguageModelMiddleware = {
    transformParams: ({ params }) => {
      const tools = (params.tools ?? []) as unknown[];
      calls.push({
        tools: tools.length,
        names: tools.map((t) => str((t as { name?: unknown }).name)),
        toolChars: JSON.stringify(tools).length,
        promptChars: JSON.stringify(params.prompt).length,
        messages: params.prompt.length,
      });
      return Promise.resolve(params);
    },
  };
  const getClient = providers.getClient.bind(
    providers,
  ) as AiProviderService['getClient'];
  providers.getClient = (slug: string) => {
    const client = getClient(slug);
    if (!client) return null;
    return (modelId: string) =>
      wrapLanguageModel({
        model: client(modelId),
        middleware: recorder,
      });
  };

  const members = new Map<string, Member>();
  async function member(business: BusinessKey, role: RoleKey): Promise<Member> {
    const key = `${business}:${role}`;
    const cached = members.get(key);
    if (cached) return cached;
    const dbRole = role === 'owner' ? 'restaurant_owner' : role;
    const find = (r: string) =>
      prisma.businessUser.findFirst({
        where: { businessId: BUSINESSES[business], role: r, status: 'active' },
        select: { userId: true, role: true, permissions: true },
        orderBy: { createdAt: 'asc' },
      });
    // A seed business without a manager is asked by its owner instead.
    const row =
      (await find(dbRole)) ??
      (role === 'manager' ? await find('restaurant_owner') : null);
    if (!row) throw new Error(`No ${dbRole} on the ${business} business`);
    members.set(key, row);
    return row;
  }

  async function memberOrNull(
    business: BusinessKey,
    role: RoleKey,
  ): Promise<Member | null> {
    try {
      return await member(business, role);
    } catch {
      return null;
    }
  }

  const businessRows = new Map<
    string,
    {
      enabledFeatures: string[];
      featureGraceExpiresAt: Date | null;
      businessKind: string;
    }
  >();
  async function businessOf(business: BusinessKey) {
    const id = BUSINESSES[business];
    const hit = businessRows.get(id);
    if (hit) return hit;
    const row = await prisma.business.findUniqueOrThrow({
      where: { id },
      select: {
        enabledFeatures: true,
        featureGraceExpiresAt: true,
        businessKind: true,
      },
    });
    businessRows.set(id, row);
    return row;
  }

  if (args.listTools) {
    for (const business of Object.keys(BUSINESSES) as BusinessKey[]) {
      const b = await businessOf(business);
      for (const role of ['owner', 'manager', 'staff'] as RoleKey[]) {
        const m = await memberOrNull(business, role);
        if (!m) continue;
        const d = toolsService.describe(
          m.role,
          m.permissions,
          b.enabledFeatures,
          b.featureGraceExpiresAt,
          b.businessKind,
        );
        console.log(`\n${business}/${role}: ${d.toolCount} tools`);
        console.log(d.names.join(' '));
      }
    }
    await app.close();
    return;
  }

  const cases = EVAL_CASES.filter(
    (c) => !args.only || args.only.has(c.id),
  ).slice(0, args.limit);
  const results: CaseResult[] = [];

  for (const c of cases) {
    const businessId = BUSINESSES[c.business];
    const m = await member(c.business, c.role);
    const b = await businessOf(c.business);
    const usable = await settings.usableProviders(businessId);
    await consent
      .acknowledge(
        businessId,
        m.userId,
        {
          version: ASSISTANT_DISCLOSURE_VERSION,
          providers: usable.map((p) => p.slug),
        },
        usable.map((p) => p.slug),
      )
      .catch(() => undefined);
    const session = await sessions.create({ businessId, userId: m.userId }, {});

    calls.length = 0;
    const res = new CaptureResponse();
    const done = new Promise<void>((r) => res.once('finish', () => r()));
    const started = Date.now();
    let thrown: string | null = null;
    try {
      await chat.stream(
        {
          userId: m.userId,
          businessId,
          sessionId: session.id,
          message: {
            role: 'user',
            parts: [{ type: 'text', text: c.question }],
          },
          membership: {
            role: m.role,
            permissions: m.permissions,
            enabledFeatures: b.enabledFeatures,
            featureGraceExpiresAt: b.featureGraceExpiresAt,
            businessKind: b.businessKind,
          },
        },
        res as never,
      );
      await done;
    } catch (err) {
      const e = err as { response?: { code?: string }; name?: string };
      thrown = e.response?.code ?? e.name ?? 'error';
      if (process.env.AGENT_EVAL_DEBUG === '1') console.error(err);
    }
    const latencyMs = Date.now() - started;
    const summary = parseSse(res.body);
    if (thrown) summary.errors.push(thrown);

    const history = await sessions.loadHistory(session.id);
    const last = [...history].reverse().find((h) => h.role === 'assistant');
    const failures = judge(c, summary);
    const result: CaseResult = {
      id: c.id,
      business: c.business,
      role: c.role,
      question: c.question,
      pass: failures.length === 0,
      failures,
      model: (last as { modelId?: string } | undefined)?.modelId ?? null,
      toolsRun: summary.toolsRun,
      requests: calls.length,
      toolsPerRequest: calls.map((x) => x.tools),
      promptCharsFirst: calls[0]?.promptChars ?? 0,
      toolCharsFirst: calls[0]?.toolChars ?? 0,
      expectedToolSent: c.tools.length
        ? c.tools.some((t) => calls[0]?.names.includes(t) ?? false)
        : null,
      estInputTokens: Math.round(
        calls.reduce((a, x) => a + x.promptChars + x.toolChars, 0) / 4,
      ),
      inputTokens: last?.usage?.promptTokens ?? 0,
      outputTokens: last?.usage?.completionTokens ?? 0,
      latencyMs,
      answer: summary.text,
      errors: summary.errors,
    };
    results.push(result);
    console.log(
      `${result.pass ? 'PASS' : 'FAIL'} ${c.id} model=${result.model} req=${result.requests} ` +
        `tools/req=${result.toolsPerRequest.join('/')} in=${result.inputTokens} out=${result.outputTokens} ` +
        `${latencyMs}ms ran=[${result.toolsRun.join(',')}]${failures.length ? ` :: ${failures.join('; ')}` : ''}`,
    );
  }

  const n = results.length || 1;
  const sum = (f: (r: CaseResult) => number) =>
    results.reduce((a, r) => a + f(r), 0);
  const allToolCounts = results.flatMap((r) => r.toolsPerRequest);
  const report = {
    label: args.label,
    at: new Date().toISOString(),
    cases: results.length,
    passed: results.filter((r) => r.pass).length,
    passRate: results.filter((r) => r.pass).length / n,
    avgToolsPerRequest:
      allToolCounts.reduce((a, x) => a + x, 0) / (allToolCounts.length || 1),
    maxToolsPerRequest: Math.max(0, ...allToolCounts),
    avgRequestsPerTurn: sum((r) => r.requests) / n,
    avgInputTokensPerTurn: sum((r) => r.inputTokens) / n,
    avgEstInputTokensPerTurn: sum((r) => r.estInputTokens) / n,
    routerRecall:
      results.filter((r) => r.expectedToolSent === true).length /
      (results.filter((r) => r.expectedToolSent !== null).length || 1),
    avgFirstRequestToolChars: sum((r) => r.toolCharsFirst) / n,
    avgFirstRequestPromptChars: sum((r) => r.promptCharsFirst) / n,
    avgOutputTokensPerTurn: sum((r) => r.outputTokens) / n,
    avgLatencyMs: sum((r) => r.latencyMs) / n,
    results,
  };
  mkdirSync(args.out, { recursive: true });
  const file = join(args.out, `${args.label}.json`);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(
    `\n${args.label}: ${report.passed}/${report.cases} passed (${Math.round(report.passRate * 100)}%), ` +
      `tools/request avg ${report.avgToolsPerRequest.toFixed(1)} max ${report.maxToolsPerRequest}, ` +
      `requests/turn ${report.avgRequestsPerTurn.toFixed(1)}, input tokens/turn ${Math.round(report.avgInputTokensPerTurn)} ` +
      `(est. ${Math.round(report.avgEstInputTokensPerTurn)}), first request tools ${Math.round(report.avgFirstRequestToolChars)} chars + prompt ${Math.round(report.avgFirstRequestPromptChars)} chars, ` +
      `expected tool sent directly ${Math.round(report.routerRecall * 100)}%, latency ${Math.round(report.avgLatencyMs)} ms -> ${file}`,
  );
  await app.close();
}

// Exit explicitly: queues and timers the app started keep the loop alive.
main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err instanceof Error ? `${err.name}: ${err.message}` : err);
    process.exit(1);
  });
