import pg from 'pg';
import { apiSession, consent, type Call, type Owner } from './catalog-fixtures';
import { restaurantOwner } from './orders-fixtures';
import { createVerifiedUser, grantFeatures, inviteToken } from './support';

/**
 * Team setup through the real API (PRD 11 §12): an owner with `team` on, and
 * members who join the way people do — invited, then accepting the link.
 * Names and past clock entries are written straight to the database
 * (test-only) so screens and checks read like a real restaurant's week.
 */

export const team = (host: Owner) => `/api/v1/business/${host.business.id}/team`;

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.E2E_DATABASE_URL ?? process.env.DATABASE_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** Test-only: a believable display name. */
export async function setUserName(email: string, name: string): Promise<void> {
  await db((c) => c.query('update users set name = $2 where email = $1', [email, name]));
}

/** Test-only: a believable address for screenshots (`priya.sharma.4821@example.in`). */
export async function setUserEmail(email: string, name: string): Promise<string> {
  const local = name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
  const next = `${local}.${Math.floor(1000 + Math.random() * 9000)}@example.in`;
  await db((c) => c.query('update users set email = $2 where email = $1', [email, next]));
  return next;
}

/**
 * Test-only: the owner's subscription on the Pro plan, straight in the
 * database. The free plan seats two members, and a real team needs more; the
 * admin plan-change route needs super-admin credentials e2e doesn't have.
 */
export async function proPlan(host: Owner): Promise<void> {
  const me = await host.call<{ subscription: { id: string } }>('GET', '/api/v1/subscription/me');
  await db((c) =>
    c.query(
      `update subscriptions set plan_id = (select id from subscription_plans where slug = 'pro'), status = 'active',
         current_period_end = now() + interval '30 days' where id = $1`,
      [me.subscription.id],
    ),
  );
}

export async function teamOwner(
  tag: string,
  businessName = 'Masala Junction',
  ownerName = 'Asha Kulkarni',
  options: { realEmail?: boolean } = {},
): Promise<Owner> {
  const host = await restaurantOwner(tag, businessName);
  await grantFeatures(host.business.id, ['team']);
  await setUserName(host.email, ownerName);
  await proPlan(host);
  const email = options.realEmail ? await setUserEmail(host.email, ownerName) : host.email;
  return { ...host, email, name: ownerName };
}

export interface TeamMemberFixture {
  email: string;
  name: string;
  call: Call;
  /** BusinessUser id. */
  id: string;
  userId: string;
}

/** Invite → accept, as the Team page and the invite link do it. */
export async function teamMember(
  host: Owner,
  tag: string,
  role: 'manager' | 'staff' | 'accountant',
  name: string,
  inviter: Call = host.call,
  options: { realEmail?: boolean } = {},
): Promise<TeamMemberFixture> {
  const user = await createVerifiedUser(tag);
  await setUserName(user.email, name);
  const email = options.realEmail ? await setUserEmail(user.email, name) : user.email;
  const call = await apiSession(email);
  await consent(call);
  const { invitation } = await inviter<{ invitation: { id: string } }>('POST', `${team(host)}/invite`, {
    email,
    role,
  });
  const token = await inviteToken(invitation.id);
  const accepted = await call<{ member: { id: string; userId: string } }>('POST', `/api/v1/invitations/${token}/accept`);
  return { email, name, call, id: accepted.member.id, userId: accepted.member.userId };
}

/** A pending invitation (not accepted), returning its id and a usable link token. */
export async function pendingInvite(
  host: Owner,
  email: string,
  role: 'manager' | 'staff' | 'accountant' = 'staff',
): Promise<{ id: string; token: string }> {
  const { invitation } = await host.call<{ invitation: { id: string } }>('POST', `${team(host)}/invite`, { email, role });
  return { id: invitation.id, token: await inviteToken(invitation.id) };
}

/**
 * Test-only: a past clock entry. `start`/`end` are instants; an entry with
 * no `end` is open. `autoClosed` mimics the 16-hour sweep.
 */
export async function seedClockEntry(
  host: Owner,
  userId: string,
  entry: { start: Date; end?: Date | null; autoClosed?: boolean; notes?: string },
): Promise<string> {
  const end = entry.autoClosed ? new Date(entry.start.getTime() + 16 * 3_600_000) : (entry.end ?? null);
  const minutes = end ? Math.round((end.getTime() - entry.start.getTime()) / 60_000) : null;
  const res = await db((c) =>
    c.query<{ id: string }>(
      `insert into staff_shifts (id, restaurant_id, user_id, status, clock_in_at, clock_out_at, duration_mins, notes, closed_reason, auto_closed, created_at, updated_at)
       values (gen_random_uuid()::text, $1, $2, $3, $4, $5, $6, $7, $8, $9, now(), now()) returning id`,
      [
        host.business.id,
        userId,
        end ? 'completed' : 'active',
        // UTC strings: the columns are timestamp without time zone, and node-pg
        // would write a Date in the machine's local time.
        entry.start.toISOString(),
        end ? end.toISOString() : null,
        minutes,
        entry.notes ?? null,
        end ? (entry.autoClosed ? 'auto' : 'clock_out') : null,
        entry.autoClosed === true,
      ],
    ),
  );
  return res.rows[0]?.id ?? '';
}

/** `HH:mm` on business day `daysAgo` before today, in Asia/Kolkata (UTC+05:30), as an instant. */
export function istAt(daysAgo: number, hhmm: string): Date {
  const [h, m] = hhmm.split(':').map(Number);
  const nowIst = new Date(Date.now() + 330 * 60_000);
  const y = nowIst.getUTCFullYear();
  const mo = nowIst.getUTCMonth();
  const d = nowIst.getUTCDate() - daysAgo;
  return new Date(Date.UTC(y, mo, d, h ?? 0, m ?? 0) - 330 * 60_000);
}
