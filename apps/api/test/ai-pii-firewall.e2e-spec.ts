// Compliance PR-1: the assistant's prompts carry no raw phone or email, run
// against a REAL customer row in pos_test. The model is a scripted mock (no
// provider is called), wrapped exactly as AgentChatService wraps the real
// one; the tool resolves the customer server-side by blind index.
//
//   DATABASE_URL=<pos_test url> pnpm --filter api exec jest \
//     --config ./test/jest-e2e.json test/ai-pii-firewall.e2e-spec.ts
import { randomUUID } from 'crypto';
import {
  jsonSchema,
  stepCountIs,
  streamText,
  tool,
  wrapLanguageModel,
} from 'ai';
import { MockLanguageModelV4, simulateReadableStream } from 'ai/test';
import { PrismaService } from 'src/modules/prisma/prisma.service';
import {
  customerPhoneWhere,
  decryptCustomerPii,
  findOrCreateCustomerByPhone,
  resolveCustomerPhoneOrThrow,
} from 'src/lib/crypto';
import { createPiiFirewall } from 'src/lib/ai/pii-firewall';

const url = process.env.DATABASE_URL ?? '';
const enabled = /\/pos_test(\?|$)/.test(url);
const d = enabled ? describe : describe.skip;

const PHONE = '9876501234';
const EMAIL = `priya.${randomUUID().slice(0, 6)}@example.test`;

d('assistant PII firewall on pos_test', () => {
  let prisma: PrismaService;
  const run = randomUUID().slice(0, 8);
  const ownerId = randomUUID();
  const businessId = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaService();
    await prisma.$connect();
    await prisma.user.create({
      data: { id: ownerId, email: `ai-owner-${run}@example.test`, name: 'O' },
    });
    await prisma.restaurant.create({
      data: {
        id: businessId,
        name: `AI ${run}`,
        slug: `ai-${run}`,
        ownerId,
        address: {},
        contact: {},
        businessInfo: {},
        settings: {},
      },
    });
    await findOrCreateCustomerByPhone(prisma, {
      restaurantId: businessId,
      phone: PHONE,
      name: 'Priya',
      createdBy: 'e2e',
      email: EMAIL,
    });
  });

  afterAll(async () => {
    if (!prisma) return;
    await prisma.customer.deleteMany({ where: { restaurantId: businessId } });
    await prisma.restaurant.deleteMany({ where: { id: businessId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    await prisma.$disconnect();
  });

  it('the provider sees placeholders only; the tool and the operator see real values', async () => {
    const prompts: string[] = [];
    let step = 0;
    const model = new MockLanguageModelV4({
      provider: 'mock',
      modelId: 'mock',
      doStream: (options) => {
        const prompt = JSON.stringify(options.prompt);
        prompts.push(prompt);
        step += 1;
        const chunks: unknown[] = [{ type: 'stream-start', warnings: [] }];
        if (step === 1) {
          // The model only knows the placeholder the operator's number became.
          const token = /\[PHONE_[0-9a-f]{8}\]/.exec(prompt)?.[0] ?? 'none';
          chunks.push({
            type: 'tool-call',
            toolCallId: 'c1',
            toolName: 'find_customer_by_phone',
            input: JSON.stringify({ phone: token }),
          });
          chunks.push({
            type: 'finish',
            finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
            usage: {
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          });
        } else {
          // Echo the result's placeholders back, split across deltas.
          const phone = /\[PHONE_[0-9a-f]{8}\]/.exec(prompt)?.[0] ?? '';
          const email = /\[EMAIL_[0-9a-f]{8}\]/.exec(prompt)?.[0] ?? '';
          const text = `Found Priya: ${phone}, ${email}.`;
          chunks.push({ type: 'text-start', id: 't1' });
          for (let i = 0; i < text.length; i += 5) {
            chunks.push({
              type: 'text-delta',
              id: 't1',
              delta: text.slice(i, i + 5),
            });
          }
          chunks.push({ type: 'text-end', id: 't1' });
          chunks.push({
            type: 'finish',
            finishReason: { unified: 'stop', raw: 'stop' },
            usage: {
              inputTokens: {
                total: 1,
                noCache: 1,
                cacheRead: 0,
                cacheWrite: 0,
              },
              outputTokens: { total: 1, text: 1, reasoning: 0 },
            },
          });
        }
        return Promise.resolve({
          stream: simulateReadableStream({ chunks: chunks as never[] }),
        });
      },
    });

    const toolInputs: string[] = [];
    const result = streamText({
      model: wrapLanguageModel({
        model,
        middleware: [createPiiFirewall().middleware],
      }),
      instructions: 'You help a restaurant.',
      messages: [
        {
          role: 'user',
          content: `Who is ${PHONE}? Also email them at ${EMAIL}.`,
        },
      ],
      tools: {
        find_customer_by_phone: tool({
          description: 'Look up a customer by phone',
          inputSchema: jsonSchema<{ phone: string }>({
            type: 'object',
            properties: { phone: { type: 'string' } },
            required: ['phone'],
          }),
          execute: async ({ phone }: { phone: string }) => {
            toolInputs.push(phone);
            const resolved = resolveCustomerPhoneOrThrow(phone);
            const row = await prisma.customer.findFirstOrThrow({
              where: {
                restaurantId: businessId,
                ...customerPhoneWhere(resolved),
              },
            });
            const c = decryptCustomerPii(row);
            return { id: c.id, name: c.name, phone: c.phone, email: c.email };
          },
        }),
      },
      stopWhen: stepCountIs(3),
    });
    const text = await result.text;

    expect(prompts).toHaveLength(2);
    for (const p of prompts) {
      expect(p).not.toContain(PHONE);
      expect(p).not.toContain(EMAIL);
      expect(p).toMatch(/\[PHONE_[0-9a-f]{8}\]/);
    }
    // The second prompt carries the tool result, tokenised too.
    expect(prompts[1]).toMatch(/\[EMAIL_[0-9a-f]{8}\]/);
    // The tool ran with the real number and found the row by blind index.
    expect(toolInputs).toEqual([PHONE]);
    // The operator reads real values.
    expect(text).toContain(EMAIL);
    expect(text).toMatch(/9876501234/);
    expect(text).not.toMatch(/\[(PHONE|EMAIL)_/);
  });
});
