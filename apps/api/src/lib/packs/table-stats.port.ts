import type { DiscoveryService } from '@nestjs/core';
import { findPackPort } from './pack-providers';

/**
 * ORD-2: the table figures the home screens show, as a read port. The table
 * pack registers its implementation under `TABLE_STATS_READER`
 * (`{ provide: TABLE_STATS_READER, useExisting: TableService }`); analytics
 * injects `TABLE_STATS` (`tableStatsPort`), so it never imports the pack.
 */
export const TABLE_STATS_READER = Symbol('TABLE_STATS_READER');
export const TABLE_STATS = Symbol('TABLE_STATS');

export interface TableStats {
  total: number;
  available: number;
  occupied: number;
  reserved: number;
  maintenance: number;
  outOfService: number;
  totalCapacity: number;
  occupiedCapacity: number;
}

export interface TableStatsReader {
  getTableStats(businessId: string): Promise<TableStats | null>;
}

/**
 * The consumer side: looks the pack's reader up on first use (it may be
 * instantiated after the consumer) and keeps it once found (it is an app
 * singleton with no per-business state). Null figures while no pack
 * provides one.
 */
export function tableStatsPort(
  discovery: Pick<DiscoveryService, 'getProviders'>,
): TableStatsReader {
  let reader: TableStatsReader | null = null;
  return {
    getTableStats(businessId: string) {
      reader ??= findPackPort<TableStatsReader>(discovery, TABLE_STATS_READER);
      return reader ? reader.getTableStats(businessId) : Promise.resolve(null);
    },
  };
}
