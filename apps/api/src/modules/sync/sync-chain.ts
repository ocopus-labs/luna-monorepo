import type { Prisma } from '@prisma/client';

/**
 * The per-device command chain (OFF-03a, offline-write-brief §3.3).
 *
 * Every command carries its device `seq` and the hash of the previous one.
 * The server keeps the furthest point each device's chain reached
 * (`device_sync_state`) and checks each arriving command against it, and
 * against its stored neighbours when it fills a slot below that point (a
 * deferred or retried command sent again). A gap, a `prevHash` that doesn't
 * match, or a command edited since it was first seen means commands were
 * deleted or changed on the device: the sale still applies (it happened), the
 * device is marked `chain_broken` and the order flagged for the manager.
 */

export interface ChainState {
  lastSeq: number;
  lastHash: string;
}

export interface ChainCommand {
  seq: number;
  prevHash: string;
  hash: string;
}

export interface ChainNeighbours {
  /** The stored command at `seq - 1`, if any. */
  prev?: { hash: string } | null;
  /** The stored command at `seq + 1`, if any. */
  next?: { prevHash: string } | null;
}

export interface ChainVerdict {
  /** The chain is broken at this command. */
  broken: boolean;
  /** This command moves the chain's furthest point. */
  advance: boolean;
}

export function chainVerdict(
  state: ChainState | null,
  cmd: ChainCommand,
  neighbours: ChainNeighbours = {},
): ChainVerdict {
  if (!state) {
    return { broken: !(cmd.seq === 1 && cmd.prevHash === ''), advance: true };
  }
  if (cmd.seq === state.lastSeq + 1) {
    return { broken: cmd.prevHash !== state.lastHash, advance: true };
  }
  if (cmd.seq > state.lastSeq + 1) return { broken: true, advance: true };
  // At or below the furthest point: a command sent again (it was deferred
  // or failed before), or one filling a gap late. It must match what its
  // neighbours committed to.
  let broken = false;
  if (cmd.seq === state.lastSeq && cmd.hash !== state.lastHash) broken = true;
  if (neighbours.prev && neighbours.prev.hash !== cmd.prevHash) broken = true;
  if (neighbours.next && neighbours.next.prevHash !== cmd.hash) broken = true;
  return { broken, advance: false };
}

/**
 * Record a verdict: move the furthest point forward (never back) and stamp
 * the first break. One atomic upsert, so two uploads from one device (direct
 * and, later, through a hub) can't move it backwards.
 */
export async function recordChainVerdict(
  db: Pick<Prisma.TransactionClient, '$executeRaw'>,
  p: {
    deviceId: string;
    restaurantId: string;
    seq: number;
    hash: string;
    broken: boolean;
    /**
     * OFF-04b: a personal device keeps one sequence across the businesses
     * it sells for, so its chain is the device's, not the business's: the
     * row follows the device and records the business it last synced for.
     */
    deviceWide?: boolean;
  },
): Promise<void> {
  if (p.deviceWide) {
    await db.$executeRaw`
      INSERT INTO "device_sync_state"
        ("device_id", "restaurant_id", "last_seq", "last_hash", "chain_broken_at", "updated_at")
      VALUES (
        ${p.deviceId}, ${p.restaurantId}, ${p.seq}, ${p.hash},
        CASE WHEN ${p.broken} THEN CURRENT_TIMESTAMP ELSE NULL END,
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("device_id") DO UPDATE SET
        "last_hash" = CASE WHEN EXCLUDED."last_seq" > "device_sync_state"."last_seq"
                           THEN EXCLUDED."last_hash" ELSE "device_sync_state"."last_hash" END,
        "restaurant_id" = CASE WHEN EXCLUDED."last_seq" > "device_sync_state"."last_seq"
                           THEN EXCLUDED."restaurant_id" ELSE "device_sync_state"."restaurant_id" END,
        "last_seq" = GREATEST("device_sync_state"."last_seq", EXCLUDED."last_seq"),
        "chain_broken_at" = COALESCE("device_sync_state"."chain_broken_at", EXCLUDED."chain_broken_at"),
        "updated_at" = CURRENT_TIMESTAMP
    `;
    return;
  }
  await db.$executeRaw`
    INSERT INTO "device_sync_state"
      ("device_id", "restaurant_id", "last_seq", "last_hash", "chain_broken_at", "updated_at")
    VALUES (
      ${p.deviceId}, ${p.restaurantId}, ${p.seq}, ${p.hash},
      CASE WHEN ${p.broken} THEN CURRENT_TIMESTAMP ELSE NULL END,
      CURRENT_TIMESTAMP
    )
    ON CONFLICT ("device_id") DO UPDATE SET
      "last_hash" = CASE WHEN EXCLUDED."last_seq" > "device_sync_state"."last_seq"
                         THEN EXCLUDED."last_hash" ELSE "device_sync_state"."last_hash" END,
      "last_seq" = GREATEST("device_sync_state"."last_seq", EXCLUDED."last_seq"),
      "chain_broken_at" = COALESCE("device_sync_state"."chain_broken_at", EXCLUDED."chain_broken_at"),
      "updated_at" = CURRENT_TIMESTAMP
    WHERE "device_sync_state"."restaurant_id" = ${p.restaurantId}
  `;
}
