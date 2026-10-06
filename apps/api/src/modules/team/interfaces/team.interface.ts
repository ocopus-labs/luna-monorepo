import {
  BusinessUser as PrismaBusinessUser,
  User as PrismaUser,
} from '@prisma/client';
import type { TeamInvitationStatus } from '@ocopus/domain';

export type BusinessUser = PrismaBusinessUser;
export type User = PrismaUser;

export interface TeamMember {
  id: string;
  userId: string;
  restaurantId: string;
  role: string;
  status: string;
  permissions: string[];
  joinedAt: Date;
  user: {
    id: string;
    name: string | null;
    email: string;
    image: string | null;
  };
}

export interface TeamInvitation {
  id: string;
  email: string;
  role: string;
  status: TeamInvitationStatus;
  invitedBy: string;
  invitedAt: Date;
  expiresAt: Date;
  token: string;
}

export { TEAM_MEMBER_STATUSES, type TeamMemberStatus } from '@ocopus/domain';

export interface RoleInfo {
  role: string;
  displayName: string;
  description: string;
  permissions: string[];
  canAssign: string[]; // Which roles can assign this role
}

export { ASSIGNABLE_ROLES, type AssignableRole } from '@ocopus/domain';
