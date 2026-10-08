import type { PageServerLoad } from './$types';

/** Attendance is MANAGER+ (team-brief §6.2): STAFF and ACCOUNTANT get the forbidden state, with no request. */
export const load: PageServerLoad = async ({ parent }) => {
  const data = await parent();
  return { attendanceAllowed: !!data.team?.attendance };
};
