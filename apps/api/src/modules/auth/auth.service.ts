import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  DEFAULT_USER_DISPLAY_PREFERENCES,
  USER_DATE_FORMATS,
  USER_TIME_FORMATS,
  type UserDateFormat,
  type UserTimeFormat,
} from '@ocopus/domain';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { PrismaService } from '../prisma/prisma.service';
import { AuthConfig } from 'src/lib/auth/auth.config';
import { resolveBusinessMembership } from 'src/lib/common/utils/business-membership.util';
import { isValidTimeZone } from 'src/lib/common/utils/date.util';
import { deletionScheduledFor } from './anonymization.service';

export interface UserWithRole {
  id: string;
  email: string;
  name?: string;
  image?: string;
  emailVerified: boolean;
  role: string;
}

export interface UserProfile {
  id: string;
  email: string;
  name?: string;
  image?: string;
  emailVerified: boolean;
  twoFactorEnabled: boolean;
  role: string;
  createdAt: Date;
  deletionRequestedAt: Date | null;
  deletionScheduledFor: Date | null;
  /**
   * The saved UI language (`preferences.language`, BCP 47), so the app
   * applies it from the profile read it already makes (i18n). Null = never
   * chosen: the business default applies, then English (i18n PR 5).
   */
  language: string | null;
}

export interface UserPreferences {
  emailNotifications: boolean;
  orderAlerts: boolean;
  paymentAlerts: boolean;
  securityAlerts: boolean;
  weeklyDigest: boolean;
  marketingEmails: boolean;
  pushNotifications: boolean;
  /** Owners: 30-day notice of a sub-processor change (DPA; compliance PR-5). */
  subprocessorNotices: boolean;
  /** BCP 47; null = not chosen (the business default, then English). */
  language: string | null;
  timezone: string;
  dateFormat: UserDateFormat;
  timeFormat: UserTimeFormat;
  defaultBusinessId: string | null;
}

/** The language every preferences row stored before i18n PR 5 (= not chosen). */
export const LEGACY_DEFAULT_LANGUAGE = 'en-IN';

export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  emailNotifications: true,
  orderAlerts: true,
  paymentAlerts: true,
  securityAlerts: true,
  weeklyDigest: true,
  marketingEmails: false,
  pushNotifications: false,
  // On by default: it is a contractual notice about where data goes, not
  // marketing. Owners can turn it off in Notifications.
  subprocessorNotices: true,
  ...DEFAULT_USER_DISPLAY_PREFERENCES,
  // Not chosen until the person picks one, so a business default can apply
  // (i18n PR 5). Readers that need a tag fall back to English.
  language: null,
};

const BOOLEAN_PREFERENCES = [
  'emailNotifications',
  'orderAlerts',
  'paymentAlerts',
  'securityAlerts',
  'weeklyDigest',
  'marketingEmails',
  'pushNotifications',
  'subprocessorNotices',
] as const;

/**
 * Stored preferences JSON -> a complete `UserPreferences`. Unknown keys are
 * dropped and a malformed value falls back to its default, so a bad row can
 * never reach a client (or be written back) as-is.
 */
export function normalizePreferences(stored: unknown): UserPreferences {
  const raw =
    stored && typeof stored === 'object' && !Array.isArray(stored)
      ? (stored as Record<string, unknown>)
      : {};
  const out: UserPreferences = { ...DEFAULT_USER_PREFERENCES };
  for (const key of BOOLEAN_PREFERENCES) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  // `en-IN` was the stored default before i18n PR 5 (every preferences
  // write saved the whole object), so it means "not chosen": the business
  // default applies. An explicit English choice is stored as `en`.
  if (
    typeof raw.language === 'string' &&
    raw.language.length <= 35 &&
    raw.language !== LEGACY_DEFAULT_LANGUAGE
  ) {
    out.language = raw.language;
  }
  if (typeof raw.timezone === 'string' && isValidTimeZone(raw.timezone)) {
    out.timezone = raw.timezone;
  }
  if ((USER_DATE_FORMATS as readonly unknown[]).includes(raw.dateFormat)) {
    out.dateFormat = raw.dateFormat as UserDateFormat;
  }
  if ((USER_TIME_FORMATS as readonly unknown[]).includes(raw.timeFormat)) {
    out.timeFormat = raw.timeFormat as UserTimeFormat;
  }
  if (typeof raw.defaultBusinessId === 'string') {
    out.defaultBusinessId = raw.defaultBusinessId;
  }
  return out;
}

export interface AuthSession {
  user: UserWithRole;
  token: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private betterAuthService: BetterAuthService<AuthConfig>,
  ) {}

  /**
   * The signed-in user's profile (`GET /users/me`), including a pending
   * deletion (BE-12).
   */
  async getUserById(userId: string): Promise<UserProfile | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        image: true,
        emailVerified: true,
        twoFactorEnabled: true,
        createdAt: true,
        deletionRequestedAt: true,
        preferences: true,
      },
    });

    if (!user) return null;

    // Role in the most recently joined business (kept for older clients).
    const businessUser = await this.prisma.businessUser.findFirst({
      where: { userId, status: 'active' },
      orderBy: { createdAt: 'desc' },
      select: { role: true },
    });

    return {
      id: user.id,
      email: user.email,
      name: user.name ?? undefined,
      image: user.image ?? undefined,
      emailVerified: user.emailVerified,
      twoFactorEnabled: user.twoFactorEnabled === true,
      role: businessUser?.role || 'staff',
      createdAt: user.createdAt,
      deletionRequestedAt: user.deletionRequestedAt,
      deletionScheduledFor: user.deletionRequestedAt
        ? deletionScheduledFor(user.deletionRequestedAt)
        : null,
      language: normalizePreferences(user.preferences).language,
    };
  }

  /**
   * Get user by email with role information
   */
  async getUserByEmail(email: string): Promise<UserWithRole | null> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { email },
        select: {
          id: true,
          email: true,
          name: true,
          image: true,
          emailVerified: true,
        },
      });

      if (!user) return null;

      const businessUser = await this.prisma.businessUser.findFirst({
        where: { userId: user.id, status: 'active' },
        orderBy: { createdAt: 'desc' },
        select: { role: true },
      });

      return {
        ...user,
        name: user.name ?? undefined,
        image: user.image ?? undefined,
        role: businessUser?.role || 'staff',
      };
    } catch (error) {
      this.logger.error(`Error getting user by email: ${error}`);
      throw new InternalServerErrorException('Failed to get user by email');
    }
  }

  /**
   * Check if user has permission for a resource
   */
  async userHasPermission(
    userId: string,
    resource: string,
    action: string,
  ): Promise<boolean> {
    try {
      const businessUser = await this.prisma.businessUser.findFirst({
        where: { userId, status: 'active' },
        select: { role: true, permissions: true },
      });

      if (!businessUser) return false;

      const role = businessUser.role;

      // Admin roles have all permissions
      if (['super_admin', 'franchise_admin', 'admin'].includes(role)) {
        return true;
      }

      // Check if permission is in user's permissions array
      const permission = `${resource}:${action}`;
      return businessUser.permissions.includes(permission);
    } catch (error) {
      this.logger.error(`Error checking user permission: ${error}`);
      return false;
    }
  }

  // The legacy `/users/users*` admin routes (list, get, role, grant/revoke
  // permission, ban, unban) and their service methods were removed (H1): they
  // took the business id from the body with no membership check and were gated
  // only on the platform `User.role`. Membership changes go through
  // `TeamService`; platform bans through `AdminService.adminBanUser`.

  /**
   * The user's preferences with defaults filled in. Only known keys are
   * returned: anything else in the stored JSON is ignored.
   */
  async getUserPreferences(userId: string): Promise<UserPreferences> {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { preferences: true },
    });
    if (!user) throw new NotFoundException('User not found');
    return normalizePreferences(user.preferences);
  }

  /**
   * Merge `patch` into the stored preferences. `defaultBusinessId` must be a
   * business the user can open right now (direct or franchise membership).
   */
  async updateUserPreferences(
    userId: string,
    patch: Partial<UserPreferences>,
  ): Promise<UserPreferences> {
    if (patch.defaultBusinessId) {
      const membership = await resolveBusinessMembership(
        this.prisma,
        userId,
        patch.defaultBusinessId,
      );
      if (!membership) {
        throw new BadRequestException({
          code: 'DEFAULT_BUSINESS_NOT_ACCESSIBLE',
          message: 'defaultBusinessId is not a business you can open',
        });
      }
    }

    const existing = await this.getUserPreferences(userId);
    const merged = normalizePreferences({
      ...existing,
      ...Object.fromEntries(
        Object.entries(patch).filter(([, v]) => v !== undefined),
      ),
      // Choosing English is a choice: keep it apart from the legacy default.
      ...(patch.language === LEGACY_DEFAULT_LANGUAGE && { language: 'en' }),
    });

    await this.prisma.user.update({
      where: { id: userId },
      data: { preferences: merged as unknown as Prisma.InputJsonObject },
    });

    this.logger.log(`Updated preferences for user ${userId}`);
    return merged;
  }

  /**
   * Purge expired sessions from the database (runs daily at 3 AM)
   */
  // 03:15, staggered from the other 3 AM jobs so they don't contend for the DB.
  @Cron('15 3 * * *')
  @CronLock('auth:cleanup-expired-sessions')
  async cleanupExpiredSessions(): Promise<void> {
    try {
      const result = await this.prisma.session.deleteMany({
        where: { expiresAt: { lt: new Date() } },
      });

      if (result.count > 0) {
        this.logger.log(`Cleaned up ${result.count} expired sessions`);
      }
    } catch (error) {
      this.logger.error(`Session cleanup failed: ${error}`);
    }
  }
}
