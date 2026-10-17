/** The result of walking one audit hash chain (compliance PR-6). */
export class AuditChainReportDto {
  /** `business:<id>` or `platform`. */
  chain: string;
  ok: boolean;
  /** Sealed rows checked. */
  checked: number;
  /** Rows written in the last minute or so, not sealed yet. */
  unsealed: number;
  lastSeq: number;
  /** The first row that doesn't fit the chain (null when intact). */
  firstBrokenId: string | null;
  /** sequence_gap | prev_hash_mismatch | hash_mismatch | partial_seal | head_mismatch */
  reason: string | null;
  verifiedAt: string;
}
