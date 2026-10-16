import { ChangeFeedController } from './change-feed.controller';

/**
 * LAN-01: the outlet hub reads `pos/changes?view=staff`, so the replica it
 * serves to every LAN till never carries more than STAFF may see, whoever is
 * signed in on the hub PC. `view` only ever narrows.
 */
describe('ChangeFeedController view', () => {
  const setup = () => {
    const feed = {
      read: jest.fn(async () => ({ cursor: 'c', more: false, changes: [] })),
    };
    return { feed, controller: new ChangeFeedController(feed as never) };
  };

  it('projects as STAFF for view=staff even when a manager is signed in', async () => {
    const { feed, controller } = setup();
    await controller.changes('biz-1', { since: 'c0', view: 'staff' }, {
      role: 'manager',
    } as never);
    expect(feed.read).toHaveBeenCalledWith('biz-1', 'staff', 'c0', undefined);
  });

  it('keeps the caller’s own role without view', async () => {
    const { feed, controller } = setup();
    await controller.changes('biz-1', { since: 'c0', limit: 10 }, {
      role: 'manager',
    } as never);
    expect(feed.read).toHaveBeenCalledWith('biz-1', 'manager', 'c0', 10);
  });
});
