import { ApiProperty } from '@nestjs/swagger';
import { TEAM_INVITATION_STATUSES } from '@ocopus/domain';

/**
 * Typed responses for the team routes (BE-TEAM-17), so `@ocopus/contract`
 * describes them instead of `content?: never`.
 *
 * PII (D8, BE-TEAM-29): STAFF and ACCOUNTANT callers get colleagues' name,
 * photo, role and status only. `email` and `permissions` are present for
 * managers and owners (and on the caller's own row).
 */

export class TeamMemberUserDto {
  id: string;
  name: string | null;
  /** Managers and owners, and the caller's own row only. */
  email?: string;
  image: string | null;
}

/** Approval PIN state on a member (managers and owners only; never the hash). */
export class TeamMemberPinDto {
  set: boolean;
  /** When the PIN was last set or changed. */
  setAt: Date | null;
  locked: boolean;
}

export class TeamMemberDto {
  id: string;
  userId: string;
  role: string;
  /** active | suspended | inactive | removed */
  status: string;
  joinedAt: Date;
  /**
   * The stored list (`[]` = role defaults). Managers and owners, and the
   * caller's own row only. Use the role defaults from `GET team/permissions`
   * to compute effective access.
   */
  permissions?: string[];
  user: TeamMemberUserDto;
  /** `GET team/:id` for managers and owners. */
  pin?: TeamMemberPinDto;
}

export class TeamMemberListResponseDto {
  members: TeamMemberDto[];
  total: number;
}

export class TeamMemberResponseDto {
  member: TeamMemberDto;
  message?: string;
}

export class TeamMessageResponseDto {
  message: string;
}

export class TeamLeaveResponseDto {
  left: boolean;
}

export class TeamStatsDto {
  /** Members, excluding removed ones. */
  total: number;
  active: number;
  suspended: number;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } })
  byRole: Record<string, number>;
  /** Pending, unexpired invitations. */
  pendingInvitations: number;
  /** Open clock shifts right now. */
  onDuty: number;
}

export class TeamStatsResponseDto {
  stats: TeamStatsDto;
}

export class TeamRoleInfoDto {
  role: string;
  displayName: string;
  description: string;
}

export class TeamRolesResponseDto {
  roles: TeamRoleInfoDto[];
}

export class TeamPermissionItemDto {
  key: string;
  label: string;
  description?: string;
}

export class TeamPermissionCategoryDto {
  category: string;
  label: string;
  /** The business's own word for the resource ("Orders"), when it differs. */
  businessLabel?: string;
  permissions: TeamPermissionItemDto[];
}

export class TeamRoleRefDto {
  role: string;
  displayName: string;
}

export class TeamPermissionTreeResponseDto {
  categories: TeamPermissionCategoryDto[];
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'array', items: { type: 'string' } },
  })
  roleDefaults: Record<string, string[]>;
  roles: TeamRoleRefDto[];
  /** The roles the caller may assign (BE-TEAM-05). */
  assignableRoles: string[];
}

// ── Invitations ─────────────────────────────────────────────────────────

export class TeamInvitationInviterDto {
  id: string;
  name: string | null;
}

export class TeamInvitationDto {
  id: string;
  email: string;
  role: string;
  /** `expired` once past `expiresAt`, even before a sweep. */
  @ApiProperty({ enum: TEAM_INVITATION_STATUSES })
  status: (typeof TEAM_INVITATION_STATUSES)[number];
  /** The custom set chosen at invite; `[]` = role defaults. */
  permissions: string[];
  invitedBy: TeamInvitationInviterDto | null;
  sentAt: Date;
  expiresAt: Date;
  acceptedAt: Date | null;
  createdAt: Date;
}

export class TeamInvitationResponseDto {
  invitation: TeamInvitationDto;
  message?: string;
}

export class TeamInvitationListResponseDto {
  invitations: TeamInvitationDto[];
  total: number;
}

export class InvitationBusinessDto {
  name: string;
  type: string;
  /** Cloudinary URL of the business logo, or null. */
  logo: string | null;
}

/** What the accept page shows the link's holder (`GET invitations/:token`). */
export class InvitationPreviewDto {
  @ApiProperty({ enum: TEAM_INVITATION_STATUSES })
  status: (typeof TEAM_INVITATION_STATUSES)[number];
  /** The invited email, only while the invitation is pending. */
  email?: string;
  role: string;
  roleLabel: string;
  business: InvitationBusinessDto;
  inviterName: string | null;
  expiresAt: Date;
}

export class InvitationPreviewResponseDto {
  invitation: InvitationPreviewDto;
}

/** CQ-22 (V-25): an invitation open for the signed-in account's email. */
export class MyInvitationDto {
  id: string;
  role: string;
  roleLabel: string;
  business: InvitationBusinessDto;
  inviterName: string | null;
  expiresAt: Date;
}

export class MyInvitationsResponseDto {
  @ApiProperty({ type: [MyInvitationDto] })
  invitations: MyInvitationDto[];
}

export class InvitationAcceptedBusinessDto {
  id: string;
  name: string;
  slug: string;
  type: string;
}

export class InvitationAcceptResponseDto {
  business: InvitationAcceptedBusinessDto;
  member: TeamMemberDto;
}

// ── Time clock ──────────────────────────────────────────────────────────

export class ClockShiftPersonDto {
  id: string;
  name: string | null;
  image?: string | null;
}

export class ClockShiftDto {
  id: string;
  userId: string;
  /** The member's membership id here, when they still have one. */
  businessUserId: string | null;
  /** active | completed */
  status: string;
  clockInAt: Date;
  clockOutAt: Date | null;
  durationMins: number | null;
  /** Own entries and managers only. */
  notes?: string | null;
  /** clock_out | auto | suspended | removed | corrected | duplicate */
  closedReason: string | null;
  /** Closed by the 16-hour sweep (D7); a manager should check it. */
  autoClosed: boolean;
  /** A manager corrected it (BE-TEAM-15). */
  edited: boolean;
  editedAt: Date | null;
  editedBy: ClockShiftPersonDto | null;
  /** Managers only. */
  editReason?: string | null;
  originalClockInAt: Date | null;
  originalClockOutAt: Date | null;
  user?: ClockShiftPersonDto;
}

export class ClockShiftResponseDto {
  shift: ClockShiftDto;
  message?: string;
}

export class CurrentClockResponseDto {
  shift: ClockShiftDto | null;
  /**
   * The caller's latest auto-closed shift from the last 7 days that no
   * manager has corrected yet, for the one-time notice (team-brief §6.1).
   */
  autoClosedNotice: ClockShiftDto | null;
}

export class ClockHistoryResponseDto {
  shifts: ClockShiftDto[];
  total: number;
}

export class OnDutyEntryDto {
  shiftId: string;
  businessUserId: string | null;
  userId: string;
  name: string | null;
  image: string | null;
  clockInAt: Date;
}

/** `GET team/shifts/active` (BE-TEAM-13). */
export class OnDutyResponseDto {
  count: number;
  shifts: OnDutyEntryDto[];
}
