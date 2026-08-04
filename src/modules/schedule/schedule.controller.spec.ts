import { BadRequestException } from '@nestjs/common';
import { ScheduleController } from './schedule.controller';
import type { ScheduleService } from './schedule.service';
import type { RequestBusinessUser } from 'src/lib/common/types/business-user.type';
import type { CreateLeaveRequestDto } from './dto';

/**
 * The two handlers that read the membership id off the request.
 *
 * `BusinessAccessGuard` did not select it, so `req.businessUser.id` was
 * `undefined` on every request. That produced two very different failures from
 * the same root cause: filing leave always 400'd with "Business user context
 * not found", and the STAFF branch of the list quietly handed every staff
 * member the whole business's leave history — because `getLeaveRequests` drops
 * the `businessUserId` filter on a falsy value.
 *
 * The guard now supplies the id. These pin the handlers so that when it is
 * genuinely absent — the franchise-owner case, which has no membership row in
 * the location at all — they fail closed rather than fall back to "no filter".
 */

const REST = 'rest-1';

function makeController() {
  const createLeaveRequest = jest.fn().mockResolvedValue({ id: 'lr-1' });
  const getLeaveRequests = jest.fn().mockResolvedValue([]);
  const controller = new ScheduleController({
    createLeaveRequest,
    getLeaveRequests,
  } as unknown as ScheduleService);

  return { controller, createLeaveRequest, getLeaveRequests };
}

/** The options object the controller hands the service, as it was called. */
function optionsOf(mock: jest.Mock): Record<string, unknown> {
  const [, options] = (mock.mock.calls as unknown[][])[0];
  return options as Record<string, unknown>;
}

const member = (
  over: Partial<RequestBusinessUser> = {},
): RequestBusinessUser => ({
  id: 'bu-1',
  role: 'staff',
  permissions: [],
  ...over,
});

const leaveDto = {
  type: 'annual',
  startDate: '2026-08-10',
  endDate: '2026-08-12',
} as CreateLeaveRequestDto;

describe('ScheduleController — filing leave', () => {
  it('files against the membership the guard resolved', async () => {
    const { controller, createLeaveRequest } = makeController();

    await controller.createLeaveRequest(REST, leaveDto, member());

    expect(createLeaveRequest).toHaveBeenCalledWith(REST, 'bu-1', leaveDto);
  });

  it('refuses when there is no membership row to file against', async () => {
    // A franchise owner reaching one of their locations. Access is real, but it
    // comes from `FranchiseUser`, so there is no roster membership here.
    const { controller, createLeaveRequest } = makeController();

    await expect(
      controller.createLeaveRequest(
        REST,
        leaveDto,
        member({
          id: undefined,
          role: 'franchise_owner',
          franchiseAccess: true,
        }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(createLeaveRequest).not.toHaveBeenCalled();
  });
});

describe('ScheduleController — reading leave', () => {
  it('scopes a staff member to their own requests', async () => {
    const { controller, getLeaveRequests } = makeController();

    await controller.getLeaveRequests(
      REST,
      undefined,
      undefined,
      undefined,
      member(),
    );

    expect(getLeaveRequests).toHaveBeenCalledWith(REST, {
      businessUserId: 'bu-1',
    });
  });

  it.each(['restaurant_owner', 'franchise_owner', 'manager'])(
    'lets a %s see the whole business',
    async (role) => {
      const { controller, getLeaveRequests } = makeController();

      await controller.getLeaveRequests(
        REST,
        undefined,
        undefined,
        undefined,
        member({ role }),
      );

      expect(optionsOf(getLeaveRequests).businessUserId).toBeUndefined();
    },
  );

  it('refuses rather than unfiltering when a staff id is missing', async () => {
    // The regression that matters. `getLeaveRequests` treats a falsy
    // `businessUserId` as "no filter", so returning here instead of throwing
    // turns a personal list into everyone's — reasons for leave included.
    const { controller, getLeaveRequests } = makeController();

    await expect(
      controller.getLeaveRequests(
        REST,
        undefined,
        undefined,
        undefined,
        member({ id: undefined }),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(getLeaveRequests).not.toHaveBeenCalled();
  });

  it('keeps the other filters', async () => {
    const { controller, getLeaveRequests } = makeController();

    await controller.getLeaveRequests(
      REST,
      'pending',
      '2026-08-01',
      '2026-08-31',
      member({ role: 'manager' }),
    );

    const options = optionsOf(getLeaveRequests);
    expect(options.status).toBe('pending');
    expect(options.startDate).toEqual(new Date('2026-08-01'));
    expect(options.endDate).toEqual(new Date('2026-08-31'));
  });
});
