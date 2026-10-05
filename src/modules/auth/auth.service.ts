import {
  Injectable,
  Logger,
  NotFoundException,
  InternalServerErrorException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { CronLock } from 'src/lib/locks';
import { AuthService as BetterAuthService } from '@thallesp/nestjs-better-auth';
import { PrismaService } from '../prisma/prisma.service';
import { AuthConfig } from 'src/lib/auth/auth.config';

export interface UserWithRole {
  id: string;
  email: string;
  name?: string;
  image?: string;
  emailVerified: boolean;
  role: string;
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
   * Get user by ID with role information
   */
  async getUserById(userId: string): Promise<UserWithRole | null> {
    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: {
          id: true,
          email: true,
          name: true,
          image: true,
          emailVerified: true,
        },
      });

      if (!user) return null;

      // Get role from business user if exists
      const businessUser = await this.prisma.businessUser.findFirst({
        where: { userId },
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
      this.logger.error(`Error getting user by ID: ${error}`);
      throw new InternalServerErrorException('Failed to get user');
    }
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
        where: { userId: user.id },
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
        where: { userId },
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
  // took `restaurantId` from the body with no membership check and were gated
  // only on the platform `User.role`. Membership changes go through
  // `TeamService`; platform bans through `AdminService.adminBanUser`.

  /**
   * Get user notification preferences
   */
  async getUserPreferences(userId: string): Promise<Record<string, boolean>> {
    const defaultPreferences = {
      emailNotifications: true,
      orderAlerts: true,
      paymentAlerts: true,
      securityAlerts: true,
      weeklyDigest: true,
      marketingEmails: false,
      pushNotifications: false,
    };

    try {
      const user = await this.prisma.user.findUnique({
        where: { id: userId },
        select: { preferences: true },
      });

      return {
        ...defaultPreferences,
        ...((user?.preferences as Record<string, boolean>) || {}),
      };
    } catch (error) {
      this.logger.error(`Error getting preferences: ${error}`);
      return defaultPreferences;
    }
  }

  /**
   * Update user notification preferences
   */
  async updateUserPreferences(
    userId: string,
    preferences: Record<string, boolean>,
  ): Promise<Record<string, boolean>> {
    try {
      const existing = await this.getUserPreferences(userId);
      const merged = { ...existing, ...preferences };

      await this.prisma.user.update({
        where: { id: userId },
        data: { preferences: merged },
      });

      this.logger.log(`Updated preferences for user ${userId}`);
      return merged;
    } catch (error) {
      this.logger.error(`Error updating preferences: ${error}`);
      throw new InternalServerErrorException('Failed to update preferences');
    }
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
