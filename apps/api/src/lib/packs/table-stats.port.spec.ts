import { TABLE_STATS_READER, tableStatsPort } from './table-stats.port';

// ORD-2: analytics reads the table pack's figures through this port; the
// pack registers its reader under TABLE_STATS_READER (no module import).
describe('tableStatsPort', () => {
  const stats = {
    total: 4,
    available: 2,
    occupied: 2,
    reserved: 0,
    maintenance: 0,
    outOfService: 0,
    totalCapacity: 16,
    occupiedCapacity: 8,
  };

  it('reads through the pack’s reader, looked up once', async () => {
    const reader = { getTableStats: jest.fn().mockResolvedValue(stats) };
    const getProviders = jest.fn(() => [
      { token: 'other', instance: {} },
      { token: TABLE_STATS_READER, instance: reader },
    ]);
    const port = tableStatsPort({ getProviders } as never);
    await expect(port.getTableStats('b-1')).resolves.toBe(stats);
    await expect(port.getTableStats('b-2')).resolves.toBe(stats);
    expect(reader.getTableStats.mock.calls).toEqual([['b-1'], ['b-2']]);
    expect(getProviders).toHaveBeenCalledTimes(1);
  });

  it('gives null figures while no pack provides a reader', async () => {
    const port = tableStatsPort({ getProviders: () => [] });
    await expect(port.getTableStats('b-1')).resolves.toBeNull();
  });
});
