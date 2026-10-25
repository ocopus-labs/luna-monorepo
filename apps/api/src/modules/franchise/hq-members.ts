import { USER_ROLES } from 'src/lib/auth/roles.constants';
import { readFranchiseRole } from 'src/lib/franchise';
import type { PrismaService } from 'src/modules/prisma';

/**
 * RX-42 (franchise-plan §2.7, §4): who an HQ member may see on the Team
 * screen, and how much of them.
 *
 * | caller        | members shown                                        | emails     | outlets        |
 * |---------------|------------------------------------------------------|------------|----------------|
 * | owner         | everyone (inactive too)                              | everyone's | all            |
 * | viewer        | active members                                       | own only   | all            |
 * | area manager  | self, active owners, area managers sharing an outlet | own only   | own scope only |
 *
 * An area manager never learns the brand's full roster, who the viewers
 * are, or which other outlets exist (RX-34 deferred this to RX-42). The
 * same rule sizes `totalStaff` on HQ analytics.
 */
export interface HqMemberOutlet {
  businessId: string;
  name: string;
}

export interface HqMember {
  userId: string;
  name: string;
  image: string | null;
  /** Owners see every address; anyone else only their own. */
  email: string | null;
  /** `franchise_owner` | `area_manager` | `viewer` (legacy manager → viewer). */
  role: string;
  status: string;
  joinedAt: Date;
  /** The founding owner (`Franchise.ownerId`): never removed or demoted. */
  founder: boolean;
  /** The caller's own row. */
  you: boolean;
  /** An area manager's outlets, as far as the caller may see them. */
  outlets: HqMemberOutlet[];
}

type RosterPrisma = Pick<PrismaService, 'franchiseUser' | 'business'>;

interface RosterRow {
  userId: string;
  role: string;
  status: string;
  joinedAt: Date;
  user: { name: string | null; email: string; image: string | null };
  outlets: Array<{ businessId: string }>;
}

const isOwner = (role: string) => role === USER_ROLES.FRANCHISE_OWNER;

/**
 * The members `viewerUserId` may see, projected (no permissions list, no
 * membership ids). `rows` is the brand's whole membership; `outletNames`
 * names the brand's live outlets (an id it doesn't name is dropped).
 */
export function visibleRoster(
  rows: readonly RosterRow[],
  viewerUserId: string,
  founderId: string | null,
  outletNames: ReadonlyMap<string, string>,
): HqMember[] {
  const me = rows.find((r) => r.userId === viewerUserId);
  if (!me || me.status !== 'active') return [];
  const role = readFranchiseRole(me.role);
  const owner = isOwner(role);
  const myScope =
    role === 'area_manager'
      ? // Live outlets only (a deleted one keeps its scope rows; hqScope drops it).
        new Set(
          me.outlets
            .map((o) => o.businessId)
            .filter((id) => outletNames.has(id)),
        )
      : null;

  const shown = rows.filter((r) => {
    if (r.userId === viewerUserId) return true;
    if (owner) return true;
    if (r.status !== 'active') return false;
    if (!myScope) return true; // viewer: every active member
    const theirRole = readFranchiseRole(r.role);
    if (isOwner(theirRole)) return true;
    if (theirRole !== 'area_manager') return false;
    return r.outlets.some((o) => myScope.has(o.businessId));
  });

  return shown.map((r) => {
    const you = r.userId === viewerUserId;
    const theirRole = readFranchiseRole(r.role);
    const outlets =
      theirRole === 'area_manager'
        ? r.outlets
            .filter(
              (o) =>
                outletNames.has(o.businessId) &&
                (!myScope || myScope.has(o.businessId)),
            )
            .map((o) => ({
              businessId: o.businessId,
              name: outletNames.get(o.businessId) ?? '',
            }))
            .sort((a, b) => a.name.localeCompare(b.name))
        : [];
    return {
      userId: r.userId,
      name: r.user.name ?? '',
      image: r.user.image ?? null,
      email: owner || you ? r.user.email : null,
      role: theirRole,
      status: r.status,
      joinedAt: r.joinedAt,
      founder: r.userId === founderId,
      you,
      outlets,
    };
  });
}

/** The brand's membership and live outlet names, for `visibleRoster`. */
export async function loadRoster(
  prisma: RosterPrisma,
  franchiseId: string,
): Promise<{ rows: RosterRow[]; outletNames: Map<string, string> }> {
  const [rows, outlets] = await Promise.all([
    prisma.franchiseUser.findMany({
      where: { franchiseId },
      select: {
        userId: true,
        role: true,
        status: true,
        joinedAt: true,
        user: { select: { name: true, email: true, image: true } },
        outlets: { select: { businessId: true } },
      },
      orderBy: [{ joinedAt: 'asc' }, { userId: 'asc' }],
    }),
    prisma.business.findMany({
      where: { franchiseId, status: { not: 'deleted' } },
      select: { id: true, name: true },
    }),
  ]);
  return { rows, outletNames: new Map(outlets.map((b) => [b.id, b.name])) };
}

/**
 * HQ analytics' `totalStaff`: owners get the brand's active members, anyone
 * else the active members they may see (`visibleRoster`).
 */
export async function countVisibleMembers(
  prisma: RosterPrisma,
  franchiseId: string,
  viewerUserId: string,
  viewerRole: string,
): Promise<number> {
  if (isOwner(readFranchiseRole(viewerRole))) {
    return prisma.franchiseUser.count({
      where: { franchiseId, status: 'active' },
    });
  }
  const { rows, outletNames } = await loadRoster(prisma, franchiseId);
  return visibleRoster(rows, viewerUserId, null, outletNames).filter(
    (m) => m.status === 'active',
  ).length;
}
