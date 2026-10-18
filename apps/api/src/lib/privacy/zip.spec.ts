import { buildZip, readZip } from './zip';

describe('buildZip (compliance PR-4 data exports)', () => {
  it('round-trips UTF-8 names and contents through deflate with valid CRCs', () => {
    const zip = buildZip([
      {
        name: 'account-data.json',
        data: JSON.stringify({ name: 'आशा', n: 1 }),
      },
      { name: 'csv/orders.csv', data: 'id,total\no-1,512.5\n' },
      { name: 'empty.txt', data: '' },
    ]);
    expect(zip.subarray(0, 4).toString('hex')).toBe('504b0304');
    const files = readZip(zip);
    expect([...files.keys()]).toEqual([
      'account-data.json',
      'csv/orders.csv',
      'empty.txt',
    ]);
    expect(
      JSON.parse(files.get('account-data.json')!.toString('utf8')),
    ).toEqual({ name: 'आशा', n: 1 });
    expect(files.get('empty.txt')!.length).toBe(0);
  });

  it('refuses duplicate or empty entry names', () => {
    expect(() =>
      buildZip([
        { name: 'a', data: '' },
        { name: 'a', data: '' },
      ]),
    ).toThrow();
    expect(() => buildZip([{ name: '/', data: '' }])).toThrow();
  });

  it('a corrupted byte fails the CRC check', () => {
    const zip = buildZip(
      [{ name: 'a.txt', data: 'hello hello hello hello' }],
      new Date(0),
    );
    const files = readZip(zip);
    expect(files.get('a.txt')!.toString()).toBe('hello hello hello hello');
    const bad = Buffer.from(zip);
    const central = bad.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    bad[central + 16] ^= 0xff;
    expect(() => readZip(bad)).toThrow(/CRC/);
  });
});
