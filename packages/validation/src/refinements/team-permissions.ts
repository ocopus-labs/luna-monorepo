import * as z from 'zod';
import { PERMISSIONS } from '@ocopus/domain/browser';
import { zUpdateMemberPermissionsDto } from '../generated/zod.gen';

/** Every permission string the API knows (`PERMISSIONS` in @ocopus/domain). */
export const ALL_PERMISSIONS = Object.values(PERMISSIONS).flatMap((group) =>
  Object.values(group),
) as string[];

const EMPTY_PERMISSIONS_MESSAGE = 'To remove all access, suspend the member instead.';

/**
 * `PATCH /business/:businessId/team/:memberId/permissions`: either a
 * non-empty permission list, or `resetToRoleDefaults: true` (PRD 00 §2.4).
 * Never `[]`: the API rejects it with the same message, because an empty list
 * would read as "role defaults" and silently restore revoked access.
 * `resetToRoleDefaults` may only be `true`.
 */
export const updateMemberPermissionsSchema = zUpdateMemberPermissionsDto
  .extend({
    permissions: z.array(z.enum(ALL_PERMISSIONS as [string, ...string[]])).optional(),
    resetToRoleDefaults: z.literal(true).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.resetToRoleDefaults === true) return;
    if (!value.permissions?.length) {
      ctx.addIssue({ code: 'custom', message: EMPTY_PERMISSIONS_MESSAGE, path: ['permissions'] });
    }
  });
export type UpdateMemberPermissionsRequest = z.infer<typeof updateMemberPermissionsSchema>;
