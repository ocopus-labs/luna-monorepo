import { error, redirect } from '@sveltejs/kit';
import {
  fetchImpersonationState,
  fetchNoticeStatus,
  fetchMaintenance,
  fetchProfile,
  loginUrl,
  maintenanceUrl,
  returnToFromUrl,
  type StaffSession,
} from '@ocopus/client-core';
import { loadApi } from '$lib/load/api';
import { bearerTransport } from '$lib/session/transport';
import { offlineMode } from '$lib/offline/read-only.svelte';
import { offlineSession } from '$lib/offline/session';
import { appLock } from '$lib/device/app-lock.svelte';
import { IS_SPA } from '$lib/platform';
import { holdForBoot, takeFromBoot } from '$lib/perf/boot';
import type { LayoutLoad } from './$types';

/**
 * Every staff user acknowledges the current privacy notice (compliance PR-5,
 * PRD 01 AUTH-FR-30): an older acknowledgement asks again.
 */
const CONSENT_PATH = '/consent';

/**
 * `staff` route class (§5.1): a staff session is required. No session →
 * `/login?returnTo=<path+query>`; an unreachable API → a retry screen, never
 * `/login` (FND-FR-25). A user without the required consent is held on the
 * consent step before any staff shell renders (AUTH-FR-30), except while an
 * admin impersonates them (PRD 01 §9 edge case 8).
 *
 * Universal (TAURI-02): on the web it runs on the server for the first
 * request (the cookie is forwarded by `handleFetch`) and in the browser
 * after that; the SPA build runs it in the browser with its bearer session.
 */
export const load: LayoutLoad = async (event) => {
  event.depends('app:session');
  // The app's cold start: `/start` read all this a moment ago and redirected
  // here; use that once instead of asking again (APK cold start, $lib/perf/boot).
  const held = takeFromBoot<Awaited<ReturnType<typeof read>>>('session');
  if (held) return held;
  const data = await read(event);
  if (!data.offline && event.untrack(() => event.url.pathname) === '/start') {
    holdForBoot('session', data);
  }
  return data;
};

async function read(event: Parameters<LayoutLoad>[0]) {
  // Read untracked: the URL only shapes redirects (returnTo, the consent
  // skip), so a client navigation doesn't re-run the session, consent,
  // profile and maintenance reads on every page change. A copy, because
  // reading the tracked URL later would still count as a dependency.
  const url = event.untrack(() => new URL(event.url.href));
  const api = loadApi(event);
  let session: StaffSession | null;
  try {
    session = await api.auth.getSession();
  } catch {
    // The app builds with no network (READ-08, read-layer-brief §6.3): the
    // last signed-in user's saved identity, inside its offline window, opens
    // the shell read-only. Anything else is the retry screen, as before.
    const saved = await offlineSession();
    if (saved) {
      offlineMode.enter();
      return {
        user: {
          id: saved.userId,
          name: saved.displayName,
          email: '',
          image: null,
          role: null,
          emailVerified: true,
        },
        impersonatedBy: null,
        analyticsConsent: null,
        impersonation: null,
        maintenance: null,
        deletion: null,
        sessionExpiresAt: null,
        language: undefined,
        offline: { until: saved.offlineReadUntil, session: saved },
      };
    }
    error(503, { message: "Can't reach the server.", kind: 'unreachable' });
  }
  // A server answered: whatever was shown offline is over.
  offlineMode.leave();
  if (!session) {
    // The SPA's bearer token is stale (expired, revoked): drop it (TAURI-02).
    await bearerTransport()?.forgetSession();
    redirect(303, loginUrl(returnToFromUrl(url)));
  }

  const impersonatedBy = session.session.impersonatedBy ?? null;
  const checkConsent = !impersonatedBy && url.pathname !== CONSENT_PATH;
  // Neither read blocks the shell: a failed consent read doesn't lock anyone
  // out (the next load asks again), and a failed profile read only hides the
  // pending-deletion banner until then.
  // Maintenance (D17): a super admin's own session passes; everyone else,
  // including a support session, goes to /maintenance. Support sessions get
  // their banner state from the server's session row (pa19).
  const ownAdmin = session.user.role === 'super_admin' && !impersonatedBy;
  const [notice, profile, impersonation, maintenance] = await Promise.all([
    checkConsent ? fetchNoticeStatus(api.staff).catch(() => null) : null,
    fetchProfile(api.staff).catch(() => null),
    impersonatedBy ? fetchImpersonationState(api.staff).catch(() => null) : null,
    ownAdmin ? null : fetchMaintenance(api.staff).catch(() => null),
  ]);
  if (maintenance?.on) redirect(303, maintenanceUrl(returnToFromUrl(url)));
  if (notice?.required) {
    redirect(303, `${CONSENT_PATH}?returnTo=${encodeURIComponent(returnToFromUrl(url))}`);
  }

  const { user } = session;
  // The app (OFF-02c): tell the native side whose token this is, so the
  // device PIN lock and an offline user switch can hold it back from anyone else.
  if (IS_SPA) void appLock.setSessionUser(user.id).catch(() => undefined);
  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      image: user.image ?? null,
      role: user.role ?? null,
      emailVerified: user.emailVerified,
    },
    impersonatedBy,
    /**
     * Product analytics consent (PostHog plan PR 3) from the notice status
     * read above: false while an admin acts as this person; null when it
     * wasn't read (the consent screen, a failed read: the gate keeps the
     * same person's last answer).
     */
    analyticsConsent: impersonatedBy ? false : notice ? notice.optional.analytics : null,
    /** The support-session banner (pa19); null unless an admin acts as this user. */
    impersonation: impersonation
      ? {
          adminName: impersonation.adminName ?? null,
          targetName: impersonation.targetName ?? null,
          targetUserId: impersonation.targetUserId,
          mode: impersonation.mode,
          expiresAt: impersonation.expiresAt,
          expired: impersonation.expired,
        }
      : null,
    /**
     * The platform maintenance status this load read (null for a super
     * admin's own session, or when it couldn't be read): seeds the shell's
     * planned-maintenance notice so it paints with the page (D17).
     */
    maintenance: maintenance
      ? {
          on: maintenance.on,
          message: maintenance.message ?? null,
          until: maintenance.until ?? null,
          startsAt: maintenance.startsAt ?? null,
        }
      : null,
    /** A pending account deletion (BE-12); null when none or not yet exposed. */
    deletion:
      profile?.deletionRequestedAt && profile.deletionScheduledFor
        ? { requestedAt: profile.deletionRequestedAt, scheduledFor: profile.deletionScheduledFor }
        : null,
    /**
     * The account's saved UI language (BCP 47), from the profile read above:
     * null when the account has none (the business default applies, i18n
     * PR 5); undefined when that read failed (keep this device's copy). The
     * layout applies it.
     */
    language: profile ? (profile.language ?? null) : undefined,
    /** The server's session expiry: bounds the offline read window (READ-08). */
    sessionExpiresAt: session.session.expiresAt ? String(session.session.expiresAt) : null,
    /** Set only for a cold offline start of the app builds (READ-08). */
    offline: null,
  };
}
