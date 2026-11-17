export {
  FRANCHISE_ROLES,
  readFranchiseRole,
  franchiseRoleSeesMoney,
} from './franchise-roles';
export { hqScope, countingFromNotes, JOINED_AT_CREATION_MS } from './hq-scope';
export type {
  HqCountingFrom,
  HqOutlet,
  HqScope,
  HqScopeOptions,
  HqScopePrisma,
} from './hq-scope';
export {
  recordFranchiseAudit,
  recordFranchiseAudits,
  franchiseAuditDetails,
} from './franchise-audit';
export type { FranchiseAuditEntry, FranchiseAuditDb } from './franchise-audit';
export {
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  JOIN_CODE_TTL_MS,
  JOIN_CODE_MAX_ATTEMPTS,
  generateJoinCode,
  normalizeJoinCode,
  hashJoinCode,
  formatJoinCode,
} from './join-code';
export { outletEligible, assertOutletEligible } from './outlet-eligibility';
export {
  isSameOwner,
  historyFloor,
  effectiveVisibleFrom,
  showsHistoryBeforeJoin,
  restampVisibleFrom,
  writeHistoryChoice,
} from './visible-from';
export type { VisibilityFacts } from './visible-from';
