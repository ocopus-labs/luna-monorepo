import { describe, expect, it } from 'vitest';
import {
  INCIDENT_CATEGORY_KEYS,
  incidentClocks,
  incidentReference,
  type IncidentClock,
} from '../src/incidents';

const byKey = (clocks: IncidentClock[]) => Object.fromEntries(clocks.map((c) => [c.key, c]));

describe('incident clocks (compliance PR-6, runbook §3)', () => {
  const base = {
    detectedAt: '2027-06-01T10:00:00.000Z',
    awareAt: '2027-06-01T12:00:00.000Z',
    lunaRole: 'both',
    personalData: true,
  };

  it('runs CERT-In 6 h from detection and the Board 72 h from awareness', () => {
    const c = byKey(incidentClocks(base, new Date('2027-06-01T13:00:00.000Z')));
    expect(c.certIn.dueAt).toBe('2027-06-01T16:00:00.000Z');
    expect(c.certIn.state).toBe('due');
    expect(c.boardReport.dueAt).toBe('2027-06-04T12:00:00.000Z');
    expect(c.boardReport.statutory).toBe(true);
    expect(c.tenants.dueAt).toBe('2027-06-02T12:00:00.000Z');
    expect(c.boardIntimation.statutory).toBe(false);
  });

  it('marks a missed clock overdue and a filled one done', () => {
    const c = byKey(
      incidentClocks(
        { ...base, tenantsNotifiedAt: '2027-06-01T18:00:00.000Z' },
        new Date('2027-06-01T17:00:00.000Z'),
      ),
    );
    expect(c.certIn.state).toBe('overdue');
    expect(c.tenants.state).toBe('done');
    expect(c.tenants.doneAt).toBe('2027-06-01T18:00:00.000Z');
  });

  it('DPDP Board clocks do not apply before Rule 7 commences (13 May 2027)', () => {
    const c = byKey(
      incidentClocks({
        ...base,
        detectedAt: '2026-10-17T04:00:00.000Z',
        awareAt: '2026-10-17T05:00:00.000Z',
      }),
    );
    expect(c.boardIntimation.state).toBe('not_applicable');
    expect(c.boardReport.note).toMatch(/13 May 2027/);
    // CERT-In applies today.
    expect(c.certIn.state).not.toBe('not_applicable');
  });

  it('as processor only, the restaurant tells the Board and its guests', () => {
    const c = byKey(incidentClocks({ ...base, lunaRole: 'processor' }));
    expect(c.tenants.state).not.toBe('not_applicable');
    expect(c.boardReport.state).toBe('not_applicable');
    expect(c.users.state).toBe('not_applicable');
  });

  it('with no personal data only CERT-In runs', () => {
    const c = incidentClocks({
      ...base,
      lunaRole: 'none',
      personalData: false,
    });
    expect(c.filter((x) => x.state !== 'not_applicable').map((x) => x.key)).toEqual(['certIn']);
  });

  it('references are INC-<IST day>-<4 hex>', () => {
    expect(incidentReference(new Date('2026-10-16T20:00:00.000Z'), 'ab12cd34-0000')).toBe(
      'INC-20261017-AB12',
    );
  });

  it('lists all 20 CERT-In Annexure I types plus other', () => {
    expect(INCIDENT_CATEGORY_KEYS).toHaveLength(21);
  });
});
