/**
 * Encrypt assistant tool error text written before BE-AI-11 (AI-24).
 *
 * New writes already encrypt `errorText` in `agent_messages.parts` and
 * `agent_tool_calls.error_text`; this re-encodes the rows written before that.
 * Reads never needed it (legacy plaintext still decodes), so this is about the
 * data at rest, not about anything rendering wrongly.
 *
 * Idempotent and resumable: already-encrypted values are skipped, rows are
 * processed in id order in batches, and each row is its own update, so an
 * interrupted run can simply be started again. Safe while the API serves:
 * every update is conditional on the row still holding exactly what was read,
 * so a turn written in between (an approval claim, a resumed answer) is left
 * alone and picked up by the next run.
 * Requires FIELD_ENCRYPTION_KEY (refuses to run without it).
 *
 *   pnpm --filter api exec ts-node -r tsconfig-paths/register \
 *     scripts/backfill-agent-error-text.ts [--dry-run] [--batch 200]
 */
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';
import {
  encryptField,
  isCiphertextEnvelope,
  isEncryptionEnabled,
} from 'src/lib/crypto/field-encryption';
import { encodeParts } from 'src/modules/agent/agent-message-parts';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** A tool part still carrying a plaintext `errorText` (what `encodeParts` encrypts). */
function hasPlainErrorText(parts: unknown): boolean {
  return (
    Array.isArray(parts) &&
    (parts as unknown[]).some((p) => {
      if (typeof p !== 'object' || p === null) return false;
      const { type, errorText } = p as { type?: unknown; errorText?: unknown };
      return (
        typeof type === 'string' &&
        (type.startsWith('tool-') || type === 'dynamic-tool') &&
        typeof errorText === 'string'
      );
    })
  );
}

async function main() {
  if (!isEncryptionEnabled()) {
    throw new Error(
      'FIELD_ENCRYPTION_KEY is not set; nothing can be encrypted.',
    );
  }
  const dryRun = process.argv.includes('--dry-run');
  const batch = Math.max(1, Number(arg('batch') ?? 200));
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL }),
  });

  let messages = 0;
  let toolCalls = 0;
  try {
    // Transcript parts. The JSON text filter is only a pre-filter; the check
    // that decides is `hasPlainErrorText`, and `encodeParts` leaves already
    // encrypted fields alone.
    let after = '';
    for (;;) {
      const rows = await prisma.$queryRaw<{ id: string; parts: unknown }[]>`
        SELECT id, parts FROM agent_messages
        WHERE id > ${after} AND parts::text LIKE '%"errorText"%'
        ORDER BY id LIMIT ${batch}`;
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        if (!hasPlainErrorText(row.parts)) continue;
        messages++;
        if (dryRun) continue;
        const next = JSON.stringify(encodeParts(row.parts as unknown[]));
        await prisma.$executeRaw`
          UPDATE agent_messages SET parts = ${next}::jsonb
          WHERE id = ${row.id} AND parts = ${JSON.stringify(row.parts)}::jsonb`;
      }
    }

    // Audit rows.
    after = '';
    for (;;) {
      const rows = await prisma.agentToolCall.findMany({
        where: { id: { gt: after }, errorText: { not: null } },
        select: { id: true, errorText: true },
        orderBy: { id: 'asc' },
        take: batch,
      });
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        if (!row.errorText || isCiphertextEnvelope(row.errorText)) continue;
        toolCalls++;
        if (dryRun) continue;
        await prisma.agentToolCall.updateMany({
          where: { id: row.id, errorText: row.errorText },
          data: { errorText: encryptField(row.errorText) },
        });
      }
    }

    console.log(
      `${dryRun ? '[dry run] would encrypt' : 'Encrypted'} errorText on ` +
        `${messages} message(s) and ${toolCalls} tool-call row(s).`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
