import { createHash, sign as signBytes, type KeyObject } from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validate, type ValidationError } from 'class-validator';
import {
  clientSupportsVariants,
  OFFLINE_ONLINE_GRANT,
  OFFLINE_SYNC_LIMITS,
  OFFLINE_SYNC_TENDERS,
  OFFLINE_TENDER_OF_METHOD,
  isOfflineApprover,
  isOfflineGrantRole,
  offlineTenderDetailsError,
  offlineCommandShapeError,
  isOfflineRefusedCommandKind,
  offlineRefusalCode,
  type OfflineRefusalCode,
  storedValueOfflineRefusal,
  offlineCommandSigningInput,
  offlineFieldsOf,
  syncReceiptSigningInput,
  type OfflineCommand,
  type OfflineCommandFields,
  type OfflineFlag,
  type OfflineGrantClaims,
  type OfflineGrantStaff,
  type OfflineSyncTender,
  type DeviceKeyAlgorithm,
} from '@ocopus/domain';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Prisma } from '@prisma/client';
import { withCatalogScope } from 'src/modules/catalog';
import { PrismaService } from 'src/modules/prisma';
import {
  DeviceAttentionEvent,
  emitDeviceAttention,
} from 'src/lib/events/push.events';
import {
  OFFLINE_BATCH_SYNCED_EVENT,
  OfflineBatchSyncedEvent,
  emitUsageEvent,
} from 'src/lib/events/usage.events';
import { roundMoney } from 'src/lib/payments/order-payment.util';
import { OrderService } from 'src/modules/order';
import type { CancelItemDto } from 'src/modules/order/dto';
import { PaymentService } from 'src/modules/payment';
import type { UserSession } from 'src/lib/common';
// From its file, not the barrel: specs stub 'src/lib/common'.
import { isUniqueViolation } from 'src/lib/common/utils/idempotency.util';
import {
  parseDevicePublicKey,
  verifyDeviceSignature,
  type RequestDevice,
} from 'src/lib/auth/device-auth';
import { getRoleRank, USER_ROLES } from 'src/lib/auth/roles.constants';
import { headCursor } from 'src/lib/sync/change-log';
import {
  createOfflineContext,
  type OfflineContext,
  type OfflineCommandResult,
} from 'src/lib/sync/offline-context';
import { chainVerdict, recordChainVerdict } from './sync-chain';
import {
  OFFLINE_GRANT_KEYRING,
  type OfflineGrantKeyring,
} from 'src/lib/auth/offline-grant-keys';
import {
  SyncAddItemsPayloadDto,
  SyncAuditPayloadDto,
  SyncCreateOrderPayloadDto,
  SyncDiscountPayloadDto,
  SyncItemStatusPayloadDto,
  SyncKotPayloadDto,
  SyncMergePayloadDto,
  SyncOrderStatusPayloadDto,
  SyncPaymentPayloadDto,
  SyncTransferPayloadDto,
  SyncVoidItemPayloadDto,
  type SyncCommandResultDto,
  type SyncCommandsResponseDto,
} from './dto';

/** A command the server can't apply: answered `rejected` and stored. */
class SyncRejection extends Error {
  readonly code: string;
  /** Store it (terminal). Unsigned or unverifiable commands aren't stored. */
  readonly store: boolean;
  constructor(p: { code: string; message: string; store?: boolean }) {
    super(p.message);
    this.code = p.code;
    this.store = p.store ?? true;
  }
}

/** A command that must wait (a dependency isn't applied yet). Not stored. */
class SyncDeferral extends Error {
  readonly code: string;
  constructor(p: { code: string }) {
    super(p.code);
    this.code = p.code;
  }
}

/** Kinds still allowed after the grant expired (§6.4: no new sales). */
const ALLOWED_AFTER_EXPIRY = new Set([
  'order.kot',
  'kds.itemStatus',
  'order.status',
  'audit.event',
]);

/**
 * Kinds redirected to the order a merge folded theirs into (§4.4). Lines keep
 * their ids through a merge, so a void or a KDS bump still names its line.
 */
const REDIRECTED_ON_MERGE = new Set([
  'order.addItems',
  'order.kot',
  'payment.record',
  'order.voidItem',
  'order.discount',
  'kds.itemStatus',
  // LAN-02: merging into an order merged since folds into where it went.
  'order.merge',
]);

/** Roles that may move an order to another table (the online route's). */
const TRANSFER_ROLES: ReadonlySet<string> = new Set([
  USER_ROLES.SUPER_ADMIN,
  USER_ROLES.FRANCHISE_OWNER,
  USER_ROLES.RESTAURANT_OWNER,
  USER_ROLES.MANAGER,
  USER_ROLES.STAFF,
]);

/**
 * Business refusals that clear by themselves: answered `deferred` (sent
 * again later), never stored as a rejection.
 */
const TRANSIENT_CODES = new Set([
  // A card/online charge in flight on the order (BE-POS-06): it resolves.
  'GATEWAY_ATTEMPT_PENDING',
  // A concurrent edit moved the order under a priced redemption.
  'ORDER_CHANGED',
]);

export interface SyncRequestContext {
  ipAddress?: string;
  userAgent?: string;
  /** CAT-9: the uploader's `x-ocopus-app-version` (raw header value). */
  appVersion?: string | string[];
}

interface DeviceKey {
  key: KeyObject;
  algorithm: DeviceKeyAlgorithm;
}

/**
 * Who sent the batch. Directly: the capturing device itself (its key checks
 * every command). Through the hub (LAN-01 `via`): the designated hub, and
 * each command is checked with its own capturing device's key, looked up
 * once per batch among this business's active shared devices.
 */
interface Uploader {
  device: RequestDevice;
  key: DeviceKey;
  via: string | null;
  relayedKeys: Map<string, DeviceKey | null>;
}

/** The device that captured (and signed) one command. */
interface CaptureDevice {
  key: DeviceKey;
  personal: boolean;
  relayed: boolean;
}

interface Actor {
  userId: string;
  name: string;
  role: string;
}

interface Authority {
  actor: Actor;
  online: boolean;
  grantStaff?: OfflineGrantStaff;
  grant?: { claims: OfflineGrantClaims; issuedAt: Date; expiresAt: Date };
  approver?: { userId: string; caps: OfflineGrantStaff['caps'] };
  /** OFF-07: the named approver was in the grant but not a manager at capture. */
  approvalStale?: boolean;
  flags: OfflineFlag[];
}

const sha256Hex = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

/** Tags stripped from every string, as the order routes' `@Sanitize()` does. */
function stripTags(value: unknown): unknown {
  if (typeof value === 'string') return value.replace(/<[^>]*>/g, '');
  if (Array.isArray(value)) return value.map(stripTags);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        stripTags(v),
      ]),
    );
  }
  return value;
}

/**
 * A short staff note for an audit row with anything that looks like a phone
 * number or an email taken out: audit details are never redacted at a
 * customer's erasure, so guest contact details must not land there.
 */
export function scrubFreeText(text: string): string {
  return text
    .replace(/\S+@\S+/g, '[email]')
    .replace(/\+?\d[\d\s().-]{5,}\d/g, '[number]')
    .slice(0, 60);
}

function validationMessage(errors: ValidationError[], prefix = ''): string {
  const out: string[] = [];
  for (const e of errors) {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    if (e.constraints)
      out.push(...Object.values(e.constraints).map((m) => `${path}: ${m}`));
    if (e.children?.length) out.push(validationMessage(e.children, path));
  }
  return out.filter(Boolean).join('; ').slice(0, 500);
}

/**
 * The offline sync endpoint (OFF-03a, offline-write-brief §3.6).
 *
 * One batch of signed commands from one shared device. Each command is
 * checked and applied on its own, in array order, through the same service
 * methods the online routes use (with an `OfflineContext`), each in its own
 * transaction that also writes its `sync_commands` row, so it applies exactly
 * once. A rejected or deferred command blocks only its dependants; a server
 * failure is answered `retry` and counted so a poison command shows `stuck`.
 */
/**
 * What the sync path answers a command kind that is online only (ORD-4
 * returns and refunds, RX-31 account receipts, RX-48 stored value, RX-49
 * alteration tickets, CQ-26 a customer on an existing bill): `rejected`,
 * with a plain reason.
 */
const OFFLINE_REFUSALS: Readonly<
  Record<OfflineRefusalCode, { code: OfflineRefusalCode; message: string }>
> = {
  OFFLINE_RETURN_NOT_ALLOWED: {
    code: 'OFFLINE_RETURN_NOT_ALLOWED',
    message:
      'Returns and refunds need a connection. Make it again once this device is online.',
  },
  ON_ACCOUNT_OFFLINE_NOT_ALLOWED: {
    code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
    message:
      'Payments against a customer’s account need a connection. Record it again once this device is online.',
  },
  WALLET_OFFLINE_NOT_ALLOWED: {
    code: 'WALLET_OFFLINE_NOT_ALLOWED',
    message:
      'Store credit top-ups need a connection. Take it again once this device is online.',
  },
  VOUCHER_OFFLINE_NOT_ALLOWED: {
    code: 'VOUCHER_OFFLINE_NOT_ALLOWED',
    message:
      'Gift vouchers need a connection. Sell it again once this device is online.',
  },
  ALTERATION_OFFLINE_NOT_ALLOWED: {
    code: 'ALTERATION_OFFLINE_NOT_ALLOWED',
    message:
      'Alteration tickets need a connection. Add the ticket again once this device is online.',
  },
  ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED: {
    code: 'ORDER_CUSTOMER_OFFLINE_NOT_ALLOWED',
    message:
      'Attaching a customer to a bill needs a connection. Attach them again once this device is online.',
  },
};

function offlineRefusalResult(
  id: string,
  refusal: OfflineRefusalCode,
): SyncCommandResultDto {
  return { id, outcome: 'rejected', ...OFFLINE_REFUSALS[refusal] };
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderService,
    private readonly payments: PaymentService,
    @Optional() private readonly events?: EventEmitter2,
    @Optional()
    @Inject(OFFLINE_GRANT_KEYRING)
    private readonly keyring?: OfflineGrantKeyring,
  ) {}

  async syncCommands(
    businessId: string,
    body: unknown,
    session: UserSession,
    device: RequestDevice | null,
    member: { role?: string | null } | undefined,
    reqCtx: SyncRequestContext = {},
  ): Promise<SyncCommandsResponseDto> {
    // The device first: an unsigned caller never gets the batch parsed.
    const key = await this.assertDevice(businessId, session, device);
    const via = SyncService.viaOf(body);
    if (via !== null) {
      await this.assertHub(businessId, device, via);
      await this.assertHubRuntime(businessId, reqCtx.appVersion);
    }
    const commands = SyncService.assertBatch(body);
    const uploader: Uploader = {
      device: device as RequestDevice,
      key,
      via,
      relayedKeys: new Map(),
    };
    const results: SyncCommandResultDto[] = [];
    for (const raw of commands) {
      results.push(
        await this.processOne(
          businessId,
          uploader,
          raw,
          session,
          member,
          reqCtx,
        ),
      );
    }
    // Each command committed in its own transaction above: business-level
    // usage statistics (PostHog plan §1.7), the count only.
    const applied = results.filter(
      (r) => r.outcome === 'applied' || r.outcome === 'applied_with_flags',
    ).length;
    if (applied > 0) {
      emitUsageEvent(
        this.events,
        OFFLINE_BATCH_SYNCED_EVENT,
        new OfflineBatchSyncedEvent(businessId, applied),
      );
    }
    const cursor = await headCursor(this.prisma);
    const receipt =
      via !== null ? this.receiptFor(businessId, via, results) : null;
    return { results, cursor, ...(receipt && { receipt }) };
  }

  /**
   * LAN-01: the cloud's signature over a relayed batch's answer, so the till
   * can tell the hub really forwarded it (`verifySyncReceipt` in
   * @ocopus/domain). Signed with the offline grant key the devices already
   * pin. None without a configured key: the till then sends directly.
   */
  private receiptFor(
    businessId: string,
    via: string,
    results: SyncCommandResultDto[],
  ): { kid: string; sig: string } | null {
    const signing = this.keyring?.signing;
    if (!signing) return null;
    // Exactly what goes on the wire (undefined members dropped).
    const wire = JSON.parse(JSON.stringify(results)) as unknown[];
    const input = syncReceiptSigningInput({ businessId, via, results: wire });
    const sig = signBytes(null, Buffer.from(input, 'utf8'), signing.privateKey);
    return { kid: signing.kid, sig: sig.toString('base64url') };
  }

  // ── Batch-level checks ────────────────────────────────────────────────

  /** The batch's `via` (LAN-01): a hub device id, or null when absent. */
  static viaOf(body: unknown): string | null {
    const via = (body as { via?: unknown } | null)?.via;
    if (via === undefined || via === null) return null;
    if (typeof via !== 'string' || via.length === 0 || via.length > 64) {
      throw new BadRequestException({
        code: 'OFFLINE_BATCH_INVALID',
        message: '`via` must be the relaying hub’s device id.',
      });
    }
    return via;
  }

  /**
   * CAT-9 (§3.6, Q10, risk R10): a hub whose runtime predates variants
   * (no `x-ocopus-app-version` ≥ 2) priced variant lines at the item price
   * while it was authority. For a business that sells by variant its relay
   * is refused (403 `HUB_RUNTIME_OUTDATED`): the tills keep their commands
   * and send them directly, where every line is re-priced and a variant-less
   * one lands in the offline review queue. The desktop update clears it.
   */
  private async assertHubRuntime(
    businessId: string,
    appVersion: string | string[] | undefined,
  ): Promise<void> {
    if (clientSupportsVariants(appVersion)) return;
    const [row] = await this.prisma.$queryRaw<{ hasVariants: boolean }[]>(
      withCatalogScope(
        businessId,
        Prisma.sql`SELECT EXISTS (SELECT 1 FROM catalog_variants t
          JOIN catalog_scope s ON s.id = t.catalog_id) AS "hasVariants"`,
      ),
    );
    if (row?.hasVariants !== true) return;
    throw new ForbiddenException({
      code: 'HUB_RUNTIME_OUTDATED',
      message:
        'This hub runs an app version that can’t sell variants. Update the desktop app on the hub PC.',
    });
  }

  /**
   * LAN-01: a relayed batch comes from the business's designated hub, and
   * `via` names it. The uploader was already checked as a shared device of
   * this business (`assertDevice`); this adds that it is the live hub.
   */
  private async assertHub(
    businessId: string,
    device: RequestDevice | null,
    via: string,
  ): Promise<void> {
    const refuse = () =>
      new ForbiddenException({
        code: 'HUB_NOT_DESIGNATED',
        message:
          'Only this business’s designated hub can relay other devices’ commands.',
      });
    if (!device || device.id !== via || device.kind !== 'shared') {
      throw refuse();
    }
    const hub = await this.prisma.device.findFirst({
      where: {
        id: via,
        businessId,
        kind: 'shared',
        isHub: true,
        revokedAt: null,
      },
      select: { id: true },
    });
    if (!hub) throw refuse();
  }

  /**
   * The capturing device of a relayed command: an active shared device of
   * this business (never a personal device: they don't join the hub).
   * Looked up once per batch; null = unknown, revoked or another business's.
   */
  private async relayedKey(
    businessId: string,
    deviceId: string,
    uploader: Uploader,
  ): Promise<DeviceKey | null> {
    if (deviceId === uploader.device.id) return uploader.key;
    if (uploader.relayedKeys.has(deviceId)) {
      return uploader.relayedKeys.get(deviceId) ?? null;
    }
    const row = await this.prisma.device.findFirst({
      where: {
        id: deviceId,
        businessId,
        kind: 'shared',
        revokedAt: null,
      },
      select: { publicKey: true, keyAlgorithm: true },
    });
    const parsed = row
      ? parseDevicePublicKey(row.keyAlgorithm, row.publicKey)
      : null;
    const key: DeviceKey | null =
      row && parsed
        ? { key: parsed, algorithm: row.keyAlgorithm as DeviceKeyAlgorithm }
        : null;
    uploader.relayedKeys.set(deviceId, key);
    return key;
  }

  static assertBatch(body: unknown): unknown[] {
    const commands = (body as { commands?: unknown } | null)?.commands;
    const invalid = () =>
      new BadRequestException({
        code: 'OFFLINE_BATCH_INVALID',
        message: `Send 1–${OFFLINE_SYNC_LIMITS.maxCommands} commands, at most 1 MB.`,
      });
    if (
      !Array.isArray(commands) ||
      commands.length === 0 ||
      commands.length > OFFLINE_SYNC_LIMITS.maxCommands
    ) {
      throw invalid();
    }
    const size = (() => {
      try {
        return JSON.stringify(commands).length;
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    })();
    if (size > OFFLINE_SYNC_LIMITS.maxBatchBytes) throw invalid();
    return commands;
  }

  /**
   * The uploader: a shared device paired to this business (its signature
   * verified by the device middleware, not revoked), with the session of
   * whoever is signed in on that device. Any session on the device may
   * upload; each command is checked against its own actor.
   */
  private async assertDevice(
    businessId: string,
    session: UserSession,
    device: RequestDevice | null,
  ): Promise<DeviceKey> {
    const refuse = () =>
      new ForbiddenException({
        code: 'OFFLINE_SYNC_DEVICE_INELIGIBLE',
        message:
          'Offline sales sync only from a shared device paired to this business, or the owner’s own device, signed in on that device.',
      });
    if (
      !device ||
      session.session?.deviceId !== device.id ||
      session.session?.impersonatedBy
    ) {
      throw refuse();
    }
    // A shared device uploads for its own business (any session on it); a
    // personal device (OFF-04b) only for its owner's session, in a business
    // the guards already checked they belong to. Each command is still
    // checked against the grant it cites (issued to this device for this
    // business) and its own actor.
    const shared = device.kind === 'shared' && device.businessId === businessId;
    const personal =
      device.kind === 'personal' &&
      !!device.userId &&
      device.userId === session.user.id;
    if (!shared && !personal) throw refuse();
    const row = await this.prisma.device.findFirst({
      where: shared
        ? { id: device.id, businessId, kind: 'shared' }
        : { id: device.id, kind: 'personal', userId: session.user.id },
      select: { publicKey: true, keyAlgorithm: true, revokedAt: true },
    });
    if (!row || row.revokedAt) throw refuse();
    if (personal) {
      // Only a device that was granted offline selling here, for this
      // person, uploads (a STAFF member's phone never was). A manager since
      // demoted still drains what they took: replay checks the role at capture.
      const granted = await this.prisma.offlineGrant.findFirst({
        where: {
          deviceId: device.id,
          businessId,
          issuedTo: session.user.id,
        },
        select: { id: true },
      });
      if (!granted) throw refuse();
    }
    const key = parseDevicePublicKey(row.keyAlgorithm, row.publicKey);
    if (!key) throw refuse();
    return { key, algorithm: row.keyAlgorithm as DeviceKeyAlgorithm };
  }

  // ── One command ───────────────────────────────────────────────────────

  private async processOne(
    businessId: string,
    uploader: Uploader,
    raw: unknown,
    session: UserSession,
    member: { role?: string | null } | undefined,
    reqCtx: SyncRequestContext,
  ): Promise<SyncCommandResultDto> {
    const id =
      raw &&
      typeof raw === 'object' &&
      typeof (raw as { id?: unknown }).id === 'string'
        ? (raw as { id: string }).id.slice(0, 64)
        : '';
    // ORD-4: returns and refunds are online only; say so plainly. RX-31:
    // so are customer receipts against an account.
    if (
      raw &&
      typeof raw === 'object' &&
      isOfflineRefusedCommandKind((raw as { kind?: unknown }).kind)
    ) {
      return offlineRefusalResult(
        id,
        offlineRefusalCode(String((raw as { kind: string }).kind)),
      );
    }
    // 1. Envelope and signature. Nothing unsigned is stored.
    const shape = offlineCommandShapeError(raw);
    if (shape) {
      return {
        id,
        outcome: 'rejected',
        code: 'OFFLINE_COMMAND_INVALID',
        message: `Malformed command (${shape}).`,
      };
    }
    const cmd = raw as OfflineCommand;
    const device = uploader.device;
    if (
      cmd.businessId !== businessId ||
      (uploader.via === null && cmd.deviceId !== device.id)
    ) {
      return {
        id: cmd.id,
        outcome: 'rejected',
        code: 'OFFLINE_SIGNATURE_INVALID',
        message:
          'The command was not captured on this device for this business.',
      };
    }
    // Relayed by the hub: checked with its own capturing device's key.
    let capture: CaptureDevice;
    if (uploader.via === null) {
      capture = {
        key: uploader.key,
        personal: device.kind === 'personal',
        relayed: false,
      };
    } else {
      const key = await this.relayedKey(businessId, cmd.deviceId, uploader);
      if (!key) {
        return {
          id: cmd.id,
          outcome: 'rejected',
          code: 'OFFLINE_SIGNATURE_INVALID',
          message:
            'The command was not captured on an active device of this business.',
        };
      }
      capture = {
        key,
        personal: false,
        relayed: cmd.deviceId !== device.id,
      };
    }
    const deviceKey = capture.key;
    let signingInput: string;
    try {
      signingInput = offlineCommandSigningInput(cmd);
    } catch {
      return {
        id: cmd.id,
        outcome: 'rejected',
        code: 'OFFLINE_COMMAND_INVALID',
        message: 'The command can’t be encoded canonically.',
      };
    }
    if (signingInput.length > OFFLINE_SYNC_LIMITS.maxCommandBytes) {
      return {
        id: cmd.id,
        outcome: 'rejected',
        code: 'OFFLINE_COMMAND_INVALID',
        message: 'The command is too large.',
      };
    }
    if (
      !verifyDeviceSignature(
        deviceKey.key,
        deviceKey.algorithm,
        signingInput,
        cmd.sig,
      )
    ) {
      return {
        id: cmd.id,
        outcome: 'rejected',
        code: 'OFFLINE_SIGNATURE_INVALID',
        message:
          'The capture signature does not verify with this device’s key.',
      };
    }
    const hash = sha256Hex(signingInput);

    // 2. Exactly once: a command already finished answers what it answered.
    const stored = await this.prisma.syncCommand.findUnique({
      where: {
        businessId_commandId: { businessId, commandId: cmd.id },
      },
    });
    if (stored) {
      if (stored.hash !== hash) {
        return {
          id: cmd.id,
          outcome: 'rejected',
          code: 'OFFLINE_ID_CONFLICT',
          message: 'This command id was already used for another command.',
        };
      }
      return SyncService.answerStored(cmd.id, stored);
    }

    const flags: OfflineFlag[] = [];
    try {
      // 3. The device's chain (tamper evidence; never blocks a sale).
      const chainBroken = await this.checkChain(
        businessId,
        cmd,
        hash,
        capture.personal,
      );
      if (chainBroken) flags.push('chain_broken');

      // 4. Dependencies.
      await this.checkDependencies(businessId, cmd);

      // 5. Who captured it, under which grant.
      const authority = await this.resolveAuthority(
        businessId,
        cmd,
        session,
        member,
        capture.personal,
        capture.relayed,
      );
      flags.push(...authority.flags);

      // 6. Apply.
      const fields = offlineFieldsOf(cmd.payload);
      if (!fields) {
        throw new SyncRejection({
          code: 'OFFLINE_COMMAND_INVALID',
          message: 'Malformed offline fields.',
        });
      }
      const result = await this.execute(
        businessId,
        cmd,
        hash,
        fields,
        authority,
        flags,
        reqCtx,
        uploader.via,
      );
      await this.clearFailures(businessId, cmd.id);
      this.alertOwnerOnLimits(businessId, cmd.deviceId, result);
      return result;
    } catch (error) {
      return this.answerError(businessId, cmd, hash, error, uploader.via);
    }
  }

  /**
   * OFF-07 (§9): a discount past the device's offline limits, or an approval
   * the server refused, is applied (the bill was paid) and the owner is told
   * (E9 `device_attention`, no amounts). After the commit; a failed push
   * never fails the command. Not for a replay of a command already applied.
   */
  private alertOwnerOnLimits(
    businessId: string,
    deviceId: string,
    result: SyncCommandResultDto,
  ): void {
    if (result.outcome !== 'applied_with_flags') return;
    const flags = (result.flags ?? []) as readonly string[];
    if (
      flags.includes('discount_over_offline_cap') ||
      flags.includes('offline_approval_refused')
    ) {
      emitDeviceAttention(
        this.events,
        new DeviceAttentionEvent(businessId, deviceId, 'offline_over_limit'),
      );
    }
  }

  private static answerStored(
    id: string,
    stored: { outcome: string; code: string | null; result: unknown },
  ): SyncCommandResultDto {
    const result = (stored.result ?? {}) as Partial<OfflineCommandResult> & {
      message?: string;
    };
    if (stored.outcome === 'rejected') {
      return {
        id,
        outcome: 'rejected',
        code: stored.code ?? 'OFFLINE_COMMAND_REJECTED',
        ...(result.message && { message: result.message }),
      };
    }
    return {
      id,
      outcome: 'replayed',
      ...(result.refs && { refs: result.refs }),
      ...(result.server && { server: result.server }),
      ...(result.flags?.length && { flags: result.flags }),
    };
  }

  private static answerApplied(
    id: string,
    result: OfflineCommandResult,
  ): SyncCommandResultDto {
    return {
      id,
      outcome: result.outcome,
      refs: result.refs,
      ...(result.server && { server: result.server }),
      ...(result.flags.length > 0 && { flags: result.flags }),
    };
  }

  /** Map a failure to its answer; rejections are stored, failures counted. */
  private async answerError(
    businessId: string,
    cmd: OfflineCommand,
    hash: string,
    error: unknown,
    via: string | null = null,
  ): Promise<SyncCommandResultDto> {
    if (error instanceof SyncDeferral) {
      return { id: cmd.id, outcome: 'deferred', code: error.code };
    }
    // A concurrent copy of this command committed first (its sync_commands
    // row won the primary key): answer what it answered.
    if (isUniqueViolation(error)) {
      const winner = await this.prisma.syncCommand.findUnique({
        where: {
          businessId_commandId: {
            businessId,
            commandId: cmd.id,
          },
        },
      });
      if (winner && winner.hash === hash)
        return SyncService.answerStored(cmd.id, winner);
    }
    let rejection: SyncRejection | null = null;
    if (error instanceof SyncRejection) rejection = error;
    else if (error instanceof HttpException) {
      const status = error.getStatus();
      if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        const body = error.getResponse();
        const obj =
          typeof body === 'object' && body
            ? (body as Record<string, unknown>)
            : {};
        const code =
          typeof obj.code === 'string' ? obj.code : 'OFFLINE_COMMAND_REJECTED';
        if (TRANSIENT_CODES.has(code)) {
          return { id: cmd.id, outcome: 'deferred', code };
        }
        const rawMessage =
          obj.message ?? (typeof body === 'string' ? body : error.message);
        const message = (
          Array.isArray(rawMessage)
            ? rawMessage.map((m) => String(m)).join('; ')
            : typeof rawMessage === 'string'
              ? rawMessage
              : error.message
        ).slice(0, 300);
        rejection = new SyncRejection({ code: code, message: message });
      }
    }
    if (rejection) {
      if (!rejection.store) {
        return {
          id: cmd.id,
          outcome: 'rejected',
          code: rejection.code,
          message: rejection.message,
        };
      }
      return this.storeRejection(businessId, cmd, hash, rejection, via);
    }
    // A server failure: retry later; count it so a poison command shows stuck.
    this.logger.error(
      `Offline command ${cmd.id} (${cmd.kind}) failed: ${error instanceof Error ? error.name : 'unknown'}`,
    );
    const attempts = await this.recordFailure(businessId, cmd);
    return {
      id: cmd.id,
      outcome: 'retry',
      code: 'OFFLINE_COMMAND_FAILED',
      attempts,
      ...(attempts >= OFFLINE_SYNC_LIMITS.stuckAfterFailures && {
        stuck: true,
      }),
    };
  }

  private async storeRejection(
    businessId: string,
    cmd: OfflineCommand,
    hash: string,
    rejection: SyncRejection,
    via: string | null = null,
  ): Promise<SyncCommandResultDto> {
    try {
      await this.prisma.syncCommand.create({
        data: {
          businessId,
          commandId: cmd.id,
          deviceId: cmd.deviceId,
          seq: cmd.seq,
          hash,
          prevHash: cmd.prevHash,
          kind: cmd.kind,
          grantId: cmd.grantId,
          actorUserId: cmd.actorUserId,
          outcome: 'rejected',
          code: rejection.code,
          result: { code: rejection.code, message: rejection.message },
          capturedAt: new Date(cmd.capturedAt),
          ...(via && { viaDeviceId: via }),
        },
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.prisma.syncCommand.findUnique({
        where: {
          businessId_commandId: {
            businessId,
            commandId: cmd.id,
          },
        },
      });
      if (winner) return SyncService.answerStored(cmd.id, winner);
    }
    await this.clearFailures(businessId, cmd.id);
    return {
      id: cmd.id,
      outcome: 'rejected',
      code: rejection.code,
      message: rejection.message,
    };
  }

  private async recordFailure(
    businessId: string,
    cmd: OfflineCommand,
  ): Promise<number> {
    try {
      const row = await this.prisma.syncCommandFailure.upsert({
        where: {
          businessId_commandId: {
            businessId,
            commandId: cmd.id,
          },
        },
        create: {
          businessId,
          commandId: cmd.id,
          deviceId: cmd.deviceId,
          kind: cmd.kind,
        },
        update: { attempts: { increment: 1 }, lastAt: new Date() },
        select: { attempts: true },
      });
      return row.attempts;
    } catch {
      return 1;
    }
  }

  private async clearFailures(
    businessId: string,
    commandId: string,
  ): Promise<void> {
    await this.prisma.syncCommandFailure
      .deleteMany({ where: { businessId, commandId } })
      .catch(() => undefined);
  }

  // ── Chain, dependencies, authority ────────────────────────────────────

  /**
   * True when this command breaks the device's chain (§3.3). A shared device
   * sells for one business, so its chain is that business's. A personal
   * device (OFF-04b) keeps one sequence across every business it sells for,
   * so its chain is checked device-wide: the neighbours may be commands of
   * another business of the same device (only their seq and hashes are read,
   * never returned).
   */
  private async checkChain(
    businessId: string,
    cmd: OfflineCommand,
    hash: string,
    deviceWide = false,
  ): Promise<boolean> {
    const scope = deviceWide
      ? { deviceId: cmd.deviceId }
      : { businessId, deviceId: cmd.deviceId };
    // Another command already holds this seq: a device never reuses one.
    const sameSeq = await this.prisma.syncCommand.findFirst({
      where: { ...scope, seq: cmd.seq },
      select: { commandId: true },
    });
    if (sameSeq && sameSeq.commandId !== cmd.id) {
      await recordChainVerdict(this.prisma, {
        deviceId: cmd.deviceId,
        businessId,
        seq: cmd.seq,
        hash,
        broken: true,
        deviceWide,
      });
      throw new SyncRejection({
        code: 'OFFLINE_SEQ_REPLAYED',
        message: 'Another command already used this sequence number.',
        store: false,
      });
    }
    const state = await this.prisma.deviceSyncState.findFirst({
      where: scope,
      select: { lastSeq: true, lastHash: true },
    });
    let neighbours = {};
    if (state && cmd.seq <= state.lastSeq) {
      const [prev, next] = await Promise.all([
        this.prisma.syncCommand.findFirst({
          where: { ...scope, seq: cmd.seq - 1 },
          select: { hash: true },
        }),
        this.prisma.syncCommand.findFirst({
          where: { ...scope, seq: cmd.seq + 1 },
          select: { prevHash: true },
        }),
      ]);
      neighbours = { prev, next };
    }
    const verdict = chainVerdict(
      state,
      { seq: cmd.seq, prevHash: cmd.prevHash, hash },
      neighbours,
    );
    if (verdict.advance || verdict.broken) {
      await recordChainVerdict(this.prisma, {
        deviceId: cmd.deviceId,
        businessId,
        seq: cmd.seq,
        hash,
        broken: verdict.broken,
        deviceWide,
      });
    }
    return verdict.broken;
  }

  /** Every `dependsOn` command applied; a rejected one rejects this one too. */
  private async checkDependencies(
    businessId: string,
    cmd: OfflineCommand,
  ): Promise<void> {
    if (cmd.dependsOn.length === 0) return;
    const rows = await this.prisma.syncCommand.findMany({
      where: { businessId, commandId: { in: cmd.dependsOn } },
      select: { commandId: true, outcome: true, kind: true },
    });
    const rejected = rows.filter((r) => r.outcome === 'rejected');
    // LAN-02: a payment waits for a merge into its order, but money taken is
    // never refused because that merge was: it lands on its own order (which
    // still exists), and the refused merge is in the device's review.
    const onlyMergesRefused =
      cmd.kind === 'payment.record' &&
      rejected.length > 0 &&
      rejected.every((r) => r.kind === 'order.merge');
    if (rejected.length > 0 && !onlyMergesRefused) {
      throw new SyncRejection({
        code: 'DEPENDENCY_REJECTED',
        message: 'A command this one depends on was rejected.',
      });
    }
    if (
      new Set(rows.map((r) => r.commandId)).size < new Set(cmd.dependsOn).size
    ) {
      throw new SyncDeferral({ code: 'DEPENDENCY_PENDING' });
    }
  }

  /**
   * The actor and the rules in force (§3.6 step 4, §4.7, §6.6). Offline: the
   * grant was issued to this device and business, the capture falls inside
   * it (new sales stop at expiry; 10 minutes' grace), the actor is in it and
   * was an active member at capture. Online (`grantId: 'online'`): the actor
   * is the person signed in, the command is fresh, the online rules apply.
   */
  private async resolveAuthority(
    businessId: string,
    cmd: OfflineCommand,
    session: UserSession,
    member: { role?: string | null } | undefined,
    personalDevice = false,
    relayed = false,
  ): Promise<Authority> {
    const capturedAt = new Date(cmd.capturedAt);
    const now = Date.now();
    const tolerance = OFFLINE_SYNC_LIMITS.clockToleranceMs;
    const flags: OfflineFlag[] = [];
    if (capturedAt.getTime() > now + tolerance) flags.push('clock_suspect');

    if (cmd.grantId === OFFLINE_ONLINE_GRANT && relayed) {
      return this.relayedOnlineAuthority(businessId, cmd, capturedAt, flags);
    }

    if (cmd.grantId === OFFLINE_ONLINE_GRANT) {
      if (cmd.actorUserId !== session.user.id) {
        throw new SyncRejection({
          code: 'OFFLINE_ACTOR_NOT_MEMBER',
          message:
            'A command captured online must be sent by the person who captured it.',
        });
      }
      if (
        capturedAt.getTime() < now - OFFLINE_SYNC_LIMITS.onlineMaxAgeMs ||
        capturedAt.getTime() > now + tolerance
      ) {
        throw new SyncRejection({
          code: 'OFFLINE_GRANT_EXPIRED',
          message:
            'A command captured online arrived too late; capture it again.',
        });
      }
      const role = member?.role ?? '';
      if (!isOfflineGrantRole(role)) {
        throw new SyncRejection({
          code: 'OFFLINE_ACTOR_NOT_MEMBER',
          message: 'Your role can’t sell at the till.',
        });
      }
      // OFF-04b: on a personal device only owners and managers keep an
      // outbox (the same rule as their offline grant).
      if (
        personalDevice &&
        getRoleRank(role) < getRoleRank(USER_ROLES.MANAGER)
      ) {
        throw new SyncRejection({
          code: 'OFFLINE_ACTION_NOT_ALLOWED',
          message:
            'On your own device, only owners and managers can sell this way.',
        });
      }
      return {
        actor: {
          userId: session.user.id,
          name: session.user.name || 'Staff',
          role,
        },
        online: true,
        flags,
      };
    }

    const grantRow = await this.prisma.offlineGrant.findFirst({
      where: {
        id: cmd.grantId,
        businessId,
        deviceId: cmd.deviceId,
      },
      select: { claims: true, issuedAt: true, expiresAt: true },
    });
    if (!grantRow) {
      throw new SyncRejection({
        code: 'OFFLINE_GRANT_UNKNOWN',
        message: 'This offline grant was not issued to this device.',
      });
    }
    const claims = grantRow.claims as unknown as OfflineGrantClaims;
    if (claims.bid !== businessId || claims.sub !== cmd.deviceId) {
      throw new SyncRejection({
        code: 'OFFLINE_GRANT_UNKNOWN',
        message: 'This offline grant was not issued to this device.',
      });
    }
    const iat = claims.iat * 1000;
    const exp = claims.exp * 1000;
    if (
      capturedAt.getTime() < iat - tolerance ||
      capturedAt.getTime() > exp + tolerance
    ) {
      flags.push('clock_suspect');
    }
    if (
      capturedAt.getTime() > exp + tolerance &&
      !ALLOWED_AFTER_EXPIRY.has(cmd.kind)
    ) {
      throw new SyncRejection({
        code: 'OFFLINE_GRANT_EXPIRED',
        message: 'This was captured after the device’s offline grant expired.',
      });
    }
    const grantStaff = claims.staff.find((s) => s.uid === cmd.actorUserId);
    if (!grantStaff) {
      throw new SyncRejection({
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
        message:
          'The person who captured this was not allowed to work offline on this device.',
      });
    }
    if (!grantStaff.caps.orders) {
      throw new SyncRejection({
        code: 'OFFLINE_ACTION_NOT_ALLOWED',
        message: 'This person can’t take orders offline.',
      });
    }
    if (!(await this.activeAt(businessId, cmd.actorUserId, capturedAt))) {
      throw new SyncRejection({
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
        message:
          'The person who captured this was not an active member at the time.',
      });
    }

    // OFF-07 (§9): a manager's device-PIN approval counts only when the
    // approver is in the grant this command cites with `approveOffline`, is
    // MANAGER+ there, and was an active MANAGER+ member at `capturedAt`.
    // Anything else is refused: the action still applies under the actor's
    // own caps (the bill was paid) and the owner gets a flag and an alert.
    let approver: Authority['approver'];
    let approvalStale = false;
    if (cmd.approval) {
      const entry =
        cmd.approval.approverUserId === cmd.actorUserId
          ? undefined // nobody approves their own action (the device never offers it)
          : claims.staff.find((s) => s.uid === cmd.approval.approverUserId);
      if (!isOfflineApprover(entry)) {
        // Not someone this grant lets approve: only a tampered device sends it.
        flags.push('offline_approval_refused');
      } else if (!(await this.managerAt(businessId, entry.uid, capturedAt))) {
        // In the grant as an approver, but no longer a manager (or member)
        // when it was captured: an honest device that hadn't heard yet.
        flags.push('offline_approval_refused');
        approvalStale = true;
      } else {
        approver = { userId: entry.uid, caps: entry.caps };
      }
      // The approval belongs to the capture: far apart = a suspect clock.
      if (
        Math.abs(Date.parse(cmd.approval.at) - capturedAt.getTime()) >
          tolerance &&
        !flags.includes('clock_suspect')
      ) {
        flags.push('clock_suspect');
      }
    }
    return {
      actor: {
        userId: cmd.actorUserId,
        name: grantStaff.name || 'Staff',
        role: grantStaff.role,
      },
      online: false,
      grantStaff,
      grant: { claims, issuedAt: new Date(iat), expiresAt: grantRow.expiresAt },
      ...(approver && { approver }),
      ...(approvalStale && { approvalStale }),
      flags,
    };
  }

  /**
   * LAN-01: a command captured online on another till and relayed by the
   * hub. The session in this request is the hub's, so "the person signed
   * in" is checked on the capturing device instead: the actor must hold a
   * live, non-support session on that device and be an active member whose
   * current role may sell at the till. The command must be fresh, as online.
   */
  private async relayedOnlineAuthority(
    businessId: string,
    cmd: OfflineCommand,
    capturedAt: Date,
    flags: OfflineFlag[],
  ): Promise<Authority> {
    const now = Date.now();
    if (
      capturedAt.getTime() < now - OFFLINE_SYNC_LIMITS.onlineMaxAgeMs ||
      capturedAt.getTime() > now + OFFLINE_SYNC_LIMITS.clockToleranceMs
    ) {
      throw new SyncRejection({
        code: 'OFFLINE_GRANT_EXPIRED',
        message:
          'A command captured online arrived too late; capture it again.',
      });
    }
    const notSignedIn = () =>
      new SyncRejection({
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
        message:
          'A command captured online must come from the person signed in on that till.',
      });
    // Sessions are found through a device already scoped to this business.
    const signedIn = await this.prisma.session.findFirst({
      where: {
        deviceId: cmd.deviceId,
        userId: cmd.actorUserId,
        impersonatedBy: null,
        expiresAt: { gt: new Date(now) },
      },
      select: { id: true },
    });
    if (!signedIn) throw notSignedIn();
    const row = await this.prisma.businessUser.findFirst({
      where: {
        businessId,
        userId: cmd.actorUserId,
        status: 'active',
      },
      select: { role: true, user: { select: { name: true } } },
    });
    const role = row?.role ?? '';
    if (!row || !isOfflineGrantRole(role)) {
      throw new SyncRejection({
        code: 'OFFLINE_ACTOR_NOT_MEMBER',
        message: 'Your role can’t sell at the till.',
      });
    }
    return {
      actor: {
        userId: cmd.actorUserId,
        name: row.user?.name || 'Staff',
        role,
      },
      online: true,
      flags,
    };
  }

  /**
   * OFF-07 (§9): a MANAGER+ member at `at`. Active then (as {@link activeAt})
   * and MANAGER+ then: MANAGER+ now and not promoted after `at`, or demoted
   * only after `at` (`business_users.role_changed_at`). The grant's role is
   * checked by the caller (it was the role when the grant was issued).
   */
  private async managerAt(
    businessId: string,
    userId: string,
    at: Date,
  ): Promise<boolean> {
    if (!(await this.activeAt(businessId, userId, at))) return false;
    const row = await this.prisma.businessUser.findFirst({
      where: { businessId, userId },
      select: { role: true, roleChangedAt: true, previousRole: true },
    });
    if (!row) return false;
    // The role then: the current one when the last change came before the
    // capture (or never happened), else the one before that change. Only
    // the last change is kept, so a second change after the capture is
    // judged by the role in between (conservative: a demotion before the
    // capture is never hidden by a later promotion).
    const changedAfter =
      !!row.roleChangedAt && row.roleChangedAt.getTime() > at.getTime();
    const roleThen = changedAfter ? row.previousRole : row.role;
    return (
      !!roleThen && getRoleRank(roleThen) >= getRoleRank(USER_ROLES.MANAGER)
    );
  }

  /** An active member at `at`: active now, or deactivated after it. */
  private async activeAt(
    businessId: string,
    userId: string,
    at: Date,
  ): Promise<boolean> {
    const row = await this.prisma.businessUser.findFirst({
      where: { businessId, userId },
      select: { status: true, deactivatedAt: true, joinedAt: true },
    });
    if (!row) return false;
    // A member re-invited after a removal: not a member before they rejoined.
    if (row.joinedAt && row.joinedAt.getTime() > at.getTime()) return false;
    if (row.status === 'active') return true;
    return !!row.deactivatedAt && row.deactivatedAt.getTime() > at.getTime();
  }

  // ── Execution ─────────────────────────────────────────────────────────

  private async validatePayload<T extends object>(
    cls: ClassConstructor<T>,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const rest: Record<string, unknown> = { ...payload };
    delete rest.offline;
    const instance = plainToInstance(cls, stripTags(rest) as object);
    const errors = await validate(instance, {
      whitelist: true,
      forbidNonWhitelisted: true,
    });
    if (errors.length > 0) {
      throw new SyncRejection({
        code: 'OFFLINE_COMMAND_INVALID',
        message: `Invalid payload: ${validationMessage(errors)}`,
      });
    }
    return instance;
  }

  /**
   * The order a merge folded `orderId` into, if any (§4.4): a merged source is
   * cancelled with `merged_into_order_id` set; follow it (at most 5 hops).
   */
  private async resolveMergedTarget(
    businessId: string,
    orderId: string,
  ): Promise<{ orderId: string; redirected: boolean }> {
    let current = orderId;
    for (let hop = 0; hop < 5; hop++) {
      const row = await this.prisma.order.findFirst({
        where: { id: current, businessId, deletedAt: null },
        select: { status: true, mergedIntoOrderId: true },
      });
      if (!row || row.status !== 'cancelled' || !row.mergedIntoOrderId) break;
      current = row.mergedIntoOrderId;
    }
    return { orderId: current, redirected: current !== orderId };
  }

  private async execute(
    businessId: string,
    cmd: OfflineCommand,
    hash: string,
    fields: OfflineCommandFields,
    authority: Authority,
    preFlags: OfflineFlag[],
    reqCtx: SyncRequestContext,
    via: string | null = null,
  ): Promise<SyncCommandResultDto> {
    const offline = !authority.online;
    const flags = [...preFlags];
    let orderId: string | undefined =
      typeof cmd.payload.orderId === 'string' ? cmd.payload.orderId : undefined;
    if (orderId && REDIRECTED_ON_MERGE.has(cmd.kind)) {
      const target = await this.resolveMergedTarget(businessId, orderId);
      if (target.redirected) {
        flags.push('redirected_to_merged_order');
        orderId = target.orderId;
      }
    }
    const ctx: OfflineContext = createOfflineContext({
      businessId,
      commandId: cmd.id,
      kind: cmd.kind,
      deviceId: cmd.deviceId,
      ...(via && { viaDeviceId: via }),
      seq: cmd.seq,
      hash,
      prevHash: cmd.prevHash,
      capturedAt: new Date(cmd.capturedAt),
      grantId: cmd.grantId,
      online: authority.online,
      actor: authority.actor,
      ...(authority.grantStaff && { grantStaff: authority.grantStaff }),
      ...(authority.grant && { grant: authority.grant }),
      menuRevision: cmd.menuRevision,
      fields,
      ...(cmd.approval && { approval: cmd.approval }),
      ...(authority.approver && { approver: authority.approver }),
      ...(authority.approvalStale && { approvalStale: true }),
      flags,
    });
    const actor = {
      role: authority.actor.role,
      userId: authority.actor.userId,
    };
    const staffId = authority.actor.userId;
    let replayedExisting = false;

    switch (cmd.kind) {
      case 'order.create': {
        const dto = await this.validatePayload(
          SyncCreateOrderPayloadDto,
          cmd.payload,
        );
        SyncService.assertCreateSupported(dto, offline);
        if (dto.idempotencyKey !== undefined && dto.idempotencyKey !== cmd.id) {
          throw new SyncRejection({
            code: 'OFFLINE_COMMAND_INVALID',
            message: 'idempotencyKey must be the command id.',
          });
        }
        if (
          !fields.orderId ||
          !fields.lineIds ||
          fields.lineIds.length !== dto.items.length
        ) {
          throw new SyncRejection({
            code: 'OFFLINE_COMMAND_INVALID',
            message:
              'An order needs its client-minted order id and one line id per item.',
          });
        }
        SyncService.assertCapturedPrices(fields, dto.items.length);
        if (dto.settle) {
          SyncService.assertInstantSaleTenders(
            dto.settle,
            fields,
            offline,
            authority.grantStaff?.caps.tenders ?? [],
          );
        }
        const res = await this.orders.createOrder(
          businessId,
          staffId,
          authority.actor.name,
          { ...dto, idempotencyKey: cmd.id },
          { ...reqCtx, actorRole: authority.actor.role },
          { offline: ctx },
        );
        replayedExisting = !!(res as { idempotentReplay?: boolean })
          .idempotentReplay;
        break;
      }
      case 'order.addItems': {
        const dto = await this.validatePayload(
          SyncAddItemsPayloadDto,
          cmd.payload,
        );
        if (!fields.lineIds || fields.lineIds.length !== dto.items.length) {
          throw new SyncRejection({
            code: 'OFFLINE_COMMAND_INVALID',
            message: 'A round needs one line id per item.',
          });
        }
        SyncService.assertCapturedPrices(fields, dto.items.length);
        await this.orders.addItemsToOrder(
          businessId,
          orderId,
          staffId,
          { items: dto.items },
          actor,
          ctx,
        );
        break;
      }
      case 'order.kot': {
        const dto = await this.validatePayload(SyncKotPayloadDto, cmd.payload);
        const kot = {
          ...(dto.printedAt && {
            printedAt: new Date(dto.printedAt).toISOString(),
          }),
          ...(dto.lineIds && {
            lineIds: dto.lineIds.map((l) => l.toLowerCase()),
          }),
        };
        if (dto.reprint) {
          await this.orders.reprintKot(businessId, orderId, staffId, ctx, kot);
        } else {
          await this.orders.printKot(businessId, orderId, staffId, ctx, kot);
        }
        break;
      }
      case 'order.voidItem': {
        const dto = await this.validatePayload(
          SyncVoidItemPayloadDto,
          cmd.payload,
        );
        await this.orders.cancelItem(
          businessId,
          orderId ?? dto.orderId,
          staffId,
          dto.itemId,
          voidItemFields(dto),
          actor,
          ctx,
        );
        break;
      }
      case 'order.discount': {
        const dto = await this.validatePayload(
          SyncDiscountPayloadDto,
          cmd.payload,
        );
        await this.orders.applyDiscount(
          businessId,
          orderId ?? dto.orderId,
          staffId,
          {
            type: dto.type,
            value: dto.value,
            ...(dto.code && { code: dto.code }),
            ...(dto.reason && { reason: dto.reason }),
          },
          actor,
          ctx,
        );
        break;
      }
      case 'order.status': {
        const dto = await this.validatePayload(
          SyncOrderStatusPayloadDto,
          cmd.payload,
        );
        await this.orders.updateOrderStatus(
          businessId,
          dto.orderId,
          staffId,
          {
            status: dto.status,
            ...(dto.reason && { reason: dto.reason }),
            ...(dto.closeUnpaid === true && { closeUnpaid: true }),
          },
          actor,
          { offline: ctx },
        );
        break;
      }
      case 'kds.itemStatus': {
        const dto = await this.validatePayload(
          SyncItemStatusPayloadDto,
          cmd.payload,
        );
        await this.orders.bulkUpdateItemStatuses(
          businessId,
          orderId ?? dto.orderId,
          staffId,
          dto.itemIds,
          dto.status,
          ctx,
        );
        break;
      }
      case 'payment.record': {
        const dto = await this.validatePayload(
          SyncPaymentPayloadDto,
          cmd.payload,
        );
        // ORD-5: credits are server-held; never spent from a synced command.
        if ((dto.method as string) === 'return_credit') {
          throw SyncService.returnCreditRefused();
        }
        // RX-31: the account and its limit are checked by the server.
        if (dto.method === 'on_account') {
          throw SyncService.onAccountRefused();
        }
        // RX-48: store credit and vouchers are server-held too.
        SyncService.assertNoStoredValue([dto.method]);
        if (offline) {
          // OFF-06 (§8.1): cash, a card on a standalone terminal (last 4 +
          // approval code) or UPI on a static QR, and only a tender the
          // person's grant lists. Never card data beyond the last 4.
          const method = dto.method as OfflineSyncTender;
          const tender = (OFFLINE_SYNC_TENDERS as readonly string[]).includes(
            method,
          )
            ? OFFLINE_TENDER_OF_METHOD[method]
            : null;
          if (!tender || !authority.grantStaff?.caps.tenders.includes(tender)) {
            throw new SyncRejection({
              code: 'OFFLINE_TENDER_UNAVAILABLE',
              message:
                'Only cash, a card on the terminal, or UPI can be recorded offline, as this person’s offline access allows.',
            });
          }
          // Free text never rides an offline payment: card and UPI have
          // their own checked fields (never more than the card's last 4).
          if (dto.transactionReference !== undefined) {
            throw new SyncRejection({
              code: 'OFFLINE_COMMAND_INVALID',
              message:
                'An offline payment carries the card’s last 4 and approval code, or a UPI reference, not free text.',
            });
          }
          const detailsError = offlineTenderDetailsError(dto);
          if (detailsError) {
            throw new SyncRejection({
              code: 'OFFLINE_COMMAND_INVALID',
              message: detailsError,
            });
          }
          if (!fields.paymentId) {
            throw new SyncRejection({
              code: 'OFFLINE_COMMAND_INVALID',
              message: 'An offline payment needs its client-minted id.',
            });
          }
          ctx.tender = {
            ...(dto.cardLast4 && { cardLast4: dto.cardLast4 }),
            ...(dto.approvalCode && { approvalCode: dto.approvalCode }),
            ...(dto.upiReference && { upiReference: dto.upiReference }),
          };
          // §4.1 fallback: the device saw the bill paid in full; a server
          // bill re-priced up since is written off up to the re-price, in
          // the payment's own transaction (commits or rolls back with it).
          if (fields.settles) {
            ctx.beforePayment = async (tx) => {
              const current = await tx.order.findFirst({
                where: {
                  id: orderId,
                  businessId,
                  deletedAt: null,
                },
                select: { balanceDue: true, offlineFlags: true },
              });
              const left = roundMoney(
                (Number(current?.balanceDue) || 0) - dto.amount,
              );
              if (current?.offlineFlags?.includes('repriced') && left > 0.005) {
                await this.orders.applyOfflinePriceAdjustmentTx(
                  tx,
                  businessId,
                  orderId,
                  staffId,
                  left,
                  ctx,
                );
              }
            };
          }
        }
        const res = await this.payments.createPayment(
          businessId,
          staffId,
          {
            orderId: orderId,
            amount: dto.amount,
            method: dto.method as never,
            idempotencyKey: cmd.id,
            ...(dto.cashReceived !== undefined && {
              cashReceived: dto.cashReceived,
            }),
            ...(dto.tipAmount !== undefined && { tipAmount: dto.tipAmount }),
            ...(dto.transactionReference && {
              transactionReference: dto.transactionReference,
            }),
          },
          reqCtx,
          ctx,
        );
        replayedExisting = !!(res as { idempotentReplay?: boolean })
          .idempotentReplay;
        break;
      }
      case 'audit.event': {
        const dto = await this.validatePayload(
          SyncAuditPayloadDto,
          cmd.payload,
        );
        await this.recordAuditEvent(businessId, dto, ctx);
        break;
      }
      case 'order.transfer': {
        const dto = await this.validatePayload(
          SyncTransferPayloadDto,
          cmd.payload,
        );
        if (offline) await this.assertCapturedUnderHub(businessId, cmd, fields);
        // As the online route: anyone who sells at the till (no accountant).
        if (!TRANSFER_ROLES.has(authority.actor.role)) {
          throw new SyncRejection({
            code: 'OFFLINE_ACTION_NOT_ALLOWED',
            message: 'Your role can’t move orders.',
          });
        }
        await this.orders.transferOrder(
          businessId,
          dto.orderId,
          staffId,
          { targetTableId: dto.targetTableId },
          ctx,
        );
        break;
      }
      case 'order.merge': {
        const dto = await this.validatePayload(
          SyncMergePayloadDto,
          cmd.payload,
        );
        if (offline) await this.assertCapturedUnderHub(businessId, cmd, fields);
        // As the online route: a manager or above (the grant's role offline).
        if (
          getRoleRank(authority.actor.role) < getRoleRank(USER_ROLES.MANAGER)
        ) {
          throw new SyncRejection({
            code: 'OFFLINE_ACTION_NOT_ALLOWED',
            message: 'Merging orders needs a manager.',
          });
        }
        await this.orders.mergeOrders(
          businessId,
          orderId ?? dto.orderId,
          staffId,
          { sourceOrderId: dto.sourceOrderId },
          ctx,
        );
        break;
      }
      default:
        throw new SyncRejection({
          code: 'OFFLINE_COMMAND_UNSUPPORTED',
          message: 'Unknown command kind.',
        });
    }

    if (ctx.result) return SyncService.answerApplied(cmd.id, ctx.result);
    if (replayedExisting) {
      const stored = await this.prisma.syncCommand.findUnique({
        where: {
          businessId_commandId: {
            businessId,
            commandId: cmd.id,
          },
        },
      });
      if (stored) return SyncService.answerStored(cmd.id, stored);
      // The key was used by a request outside the sync path: same command id
      // reused for something else.
      throw new SyncRejection({
        code: 'OFFLINE_ID_CONFLICT',
        message: 'This command id was already used.',
      });
    }
    throw new Error('Offline command applied without a record');
  }

  /**
   * LAN-02 (§2.2, §10.4): a transfer or merge captured offline needs the
   * outlet hub: one writer saw every order. The command names the hub that
   * was authority (`offline.hub`); it must be a Windows device paired as
   * shared to this business, not removed before the capture, and **the**
   * hub at the capture: the latest designation at or before `capturedAt`
   * names it, and it wasn't cleared after that (the audit trail of
   * `device.hub_designated` / `device.hub_cleared`). Without a hub a till
   * can't see the other tills' orders, so the device never offers them;
   * anything else is refused.
   */
  private async assertCapturedUnderHub(
    businessId: string,
    cmd: OfflineCommand,
    fields: OfflineCommandFields,
  ): Promise<void> {
    const refuse = () =>
      new SyncRejection({
        code: 'OFFLINE_ACTION_NOT_ALLOWED',
        message: 'Moving or merging orders offline needs the kitchen hub.',
      });
    if (!fields.hub) throw refuse();
    const hub = await this.prisma.device.findFirst({
      where: { id: fields.hub, businessId, kind: 'shared' },
      select: { platform: true, revokedAt: true },
    });
    if (!hub || hub.platform !== 'windows') throw refuse();
    const capturedAt = new Date(cmd.capturedAt);
    if (hub.revokedAt && hub.revokedAt.getTime() < capturedAt.getTime()) {
      throw refuse();
    }
    // The hub of this business at the capture (designating another PC moves
    // the role, so the latest designation names the hub of the moment).
    const designated = await this.prisma.auditLog.findFirst({
      where: {
        businessId,
        action: 'device.hub_designated',
        resource: 'device',
        createdAt: { lte: capturedAt },
      },
      orderBy: { createdAt: 'desc' },
      select: { resourceId: true, createdAt: true },
    });
    if (!designated || designated.resourceId !== fields.hub) throw refuse();
    const cleared = await this.prisma.auditLog.findFirst({
      where: {
        businessId,
        action: 'device.hub_cleared',
        resource: 'device',
        resourceId: fields.hub,
        createdAt: { gt: designated.createdAt, lte: capturedAt },
      },
      select: { id: true },
    });
    if (cleared) throw refuse();
  }

  /**
   * ORD-3: an instant sale on the sync path (`order.create` with `settle`).
   * One client-minted payment id per tender; no late-cash override (offline
   * cash lands in the session open at capture). Offline, every tender obeys
   * the OFF-06 rules `payment.record` does: cash, a card on the terminal
   * (last 4 + approval code) or UPI on the QR, only a tender the person's
   * grant lists, and never free text.
   */
  /** ORD-5: a synced command spending return credit (online only). */
  private static returnCreditRefused(): SyncRejection {
    return new SyncRejection({
      code: 'OFFLINE_RETURN_CREDIT_NOT_ALLOWED',
      message:
        'Return credit is checked by the server. Take it again once this device is online.',
    });
  }

  /** RX-31: a synced command putting a bill on account (online only). */
  private static onAccountRefused(): SyncRejection {
    return new SyncRejection({
      code: 'ON_ACCOUNT_OFFLINE_NOT_ALLOWED',
      message:
        'Putting a bill on account needs a connection. Take it again once this device is online.',
    });
  }

  /**
   * RX-48: a `store_credit` or `gift_voucher` tender is never taken from a
   * synced command (balances are held by the server), offline or not.
   */
  private static assertNoStoredValue(methods: readonly string[]): void {
    for (const method of methods) {
      const code = storedValueOfflineRefusal(method);
      if (code) {
        throw new SyncRejection({
          code,
          message:
            code === 'WALLET_OFFLINE_NOT_ALLOWED'
              ? 'Store credit needs a connection. Take it again once this device is online.'
              : 'Gift vouchers need a connection. Take it again once this device is online.',
        });
      }
    }
  }

  private static assertInstantSaleTenders(
    settle: NonNullable<SyncCreateOrderPayloadDto['settle']>,
    fields: OfflineCommandFields,
    offline: boolean,
    grantTenders: readonly string[],
  ): void {
    const invalid = (message: string) =>
      new SyncRejection({ code: 'OFFLINE_COMMAND_INVALID', message });
    if ((fields.paymentIds?.length ?? 0) !== settle.payments.length) {
      throw invalid(
        'An instant sale needs its client-minted payment ids, one per payment.',
      );
    }
    if (settle.lateCash !== undefined) {
      throw invalid('Late cash is not sent with a synced sale.');
    }
    // ORD-5: credits are server-held; never spent from a synced command.
    if (settle.payments.some((t) => (t.method as string) === 'return_credit')) {
      throw SyncService.returnCreditRefused();
    }
    if (settle.payments.some((t) => (t.method as string) === 'on_account')) {
      throw SyncService.onAccountRefused();
    }
    // RX-48: store credit and vouchers are server-held too.
    SyncService.assertNoStoredValue(settle.payments.map((t) => t.method));
    if (!offline) return;
    for (const t of settle.payments) {
      const method = t.method as OfflineSyncTender;
      const tender = (OFFLINE_SYNC_TENDERS as readonly string[]).includes(
        method,
      )
        ? OFFLINE_TENDER_OF_METHOD[method]
        : null;
      if (!tender || !grantTenders.includes(tender)) {
        throw new SyncRejection({
          code: 'OFFLINE_TENDER_UNAVAILABLE',
          message:
            'Only cash, a card on the terminal, or UPI can be recorded offline, as this person’s offline access allows.',
        });
      }
      if (t.transactionReference !== undefined) {
        throw invalid(
          'An offline payment carries the card’s last 4 and approval code, or a UPI reference, not free text.',
        );
      }
      const detailsError = offlineTenderDetailsError(t);
      if (detailsError) throw invalid(detailsError);
    }
  }

  /** Customers, coupons, points, delivery and app orders are online only (§2.2). */
  private static assertCreateSupported(
    dto: SyncCreateOrderPayloadDto,
    offline: boolean,
  ): void {
    const unsupported =
      dto.customerId ||
      dto.customerInfo ||
      dto.couponCode ||
      dto.loyaltyRedemption ||
      dto.deliveryLocation ||
      dto.orderType === 'delivery' ||
      dto.orderType === 'online' ||
      (dto.orderSource && dto.orderSource !== 'pos') ||
      dto.channel ||
      (dto as { externalOrderId?: unknown }).externalOrderId ||
      (offline && dto.managerApprovalToken);
    if (unsupported) {
      throw new SyncRejection({
        code: 'OFFLINE_COMMAND_UNSUPPORTED',
        message:
          'Customers, coupons, points, delivery, app orders and approval tokens are online only.',
      });
    }
  }

  private static assertCapturedPrices(
    fields: OfflineCommandFields,
    lines: number,
  ): void {
    if (
      fields.capturedUnitPrices &&
      fields.capturedUnitPrices.length !== lines
    ) {
      throw new SyncRejection({
        code: 'OFFLINE_COMMAND_INVALID',
        message: 'capturedUnitPrices needs one price per item.',
      });
    }
  }

  /** `audit.event`: a local-only fact (reprint, drawer kick, discard, PIN lockout). */
  private async recordAuditEvent(
    businessId: string,
    dto: SyncAuditPayloadDto,
    ctx: OfflineContext,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      let orderId: string | null = null;
      if (dto.orderId) {
        const order = await tx.order.findFirst({
          where: { id: dto.orderId, businessId },
          select: { id: true },
        });
        if (!order) {
          throw new SyncRejection({
            code: 'OFFLINE_COMMAND_REJECTED',
            message: 'Order not found.',
          });
        }
        orderId = order.id;
      }
      await tx.auditLog.create({
        data: {
          businessId,
          userId: ctx.actor.userId,
          action: `offline.${dto.event}`,
          resource: orderId ? 'order' : 'device',
          resourceId: orderId ?? ctx.deviceId,
          details: {
            source: 'offline',
            deviceId: ctx.deviceId,
            capturedAt: ctx.capturedAt.toISOString(),
            ...(dto.reason && { reason: scrubFreeText(dto.reason) }),
            ...(dto.count !== undefined && { count: dto.count }),
          },
        },
      });
      await ctx.commit(tx, { orderId });
    });
  }
}

/**
 * A synced void's own fields (no approval token: sync carries none), with
 * CQ-8's part of the line as the device split it.
 */
function voidItemFields(dto: SyncVoidItemPayloadDto): CancelItemDto {
  return {
    reason: dto.reason,
    ...(dto.note && { note: dto.note }),
    ...(dto.quantity !== undefined && { quantity: dto.quantity }),
    ...(dto.cancelledLineId && {
      cancelledLineId: dto.cancelledLineId.toLowerCase(),
    }),
  };
}
