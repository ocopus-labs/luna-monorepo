import { BadRequestException } from '@nestjs/common';
import {
  DesktopUpdateService,
  compareVersions,
  parseManifest,
  updateFor,
} from './desktop-update.service';
import { DesktopUpdateController } from './desktop-update.controller';

const MANIFEST = {
  version: '0.2.0',
  notes: 'Faster KOTs',
  pub_date: '2026-11-01T00:00:00Z',
  platforms: {
    'windows-x86_64': {
      signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
      url: 'https://cdn.example.in/desktop/Luna_0.2.0_x64-setup.exe',
    },
    'windows-aarch64': {
      signature: 'sig',
      url: 'http://insecure.example/x.exe',
    },
  },
};

describe('desktop update feed (BE-TAURI-05)', () => {
  it('orders versions, pre-releases below their release', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBeGreaterThan(0);
    expect(compareVersions('0.10.0', '0.9.9')).toBeGreaterThan(0);
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0);
    expect(compareVersions('1.0.0-beta.1', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0);
  });

  it('drops platforms without a signature or an https url', () => {
    const m = parseManifest(MANIFEST);
    expect(Object.keys(m?.platforms ?? {})).toEqual(['windows-x86_64']);
    expect(parseManifest({ version: 'nope', platforms: {} })).toBeNull();
    expect(parseManifest(null)).toBeNull();
  });

  it('offers a newer signed build for the platform, else nothing', () => {
    const m = parseManifest(MANIFEST);
    expect(updateFor(m, 'windows', 'x86_64', '0.1.0')).toEqual({
      version: '0.2.0',
      notes: 'Faster KOTs',
      pub_date: '2026-11-01T00:00:00Z',
      url: 'https://cdn.example.in/desktop/Luna_0.2.0_x64-setup.exe',
      signature: 'dW50cnVzdGVkIGNvbW1lbnQ6IHNpZ25hdHVyZQ==',
    });
    expect(updateFor(m, 'windows', 'x86_64', '0.2.0')).toBeNull();
    expect(updateFor(m, 'windows', 'x86_64', '0.3.0')).toBeNull();
    expect(updateFor(m, 'windows', 'aarch64', '0.1.0')).toBeNull();
    expect(updateFor(null, 'windows', 'x86_64', '0.1.0')).toBeNull();
  });

  it('reads the manifest from the environment and tolerates junk', () => {
    const svc = new DesktopUpdateService({
      DESKTOP_UPDATE_MANIFEST: JSON.stringify(MANIFEST),
    });
    expect(svc.latest('windows', 'x86_64', '0.1.0')?.version).toBe('0.2.0');
    expect(
      new DesktopUpdateService({ DESKTOP_UPDATE_MANIFEST: '{bad' }).manifest(),
    ).toBeNull();
    expect(new DesktopUpdateService({}).manifest()).toBeNull();
  });

  describe('controller', () => {
    const res = () => {
      const r = { statusCode: 200, headers: {} as Record<string, string> };
      return {
        r,
        res: {
          status: (c: number) => {
            r.statusCode = c;
          },
          setHeader: (k: string, v: string) => {
            r.headers[k] = v;
          },
        } as never,
      };
    };
    const controller = new DesktopUpdateController(
      new DesktopUpdateService({
        DESKTOP_UPDATE_MANIFEST: JSON.stringify(MANIFEST),
      }),
    );

    it('answers 200 with the update or 204 when current', () => {
      const a = res();
      expect(
        controller.latest('windows', 'x86_64', '0.1.0', a.res)?.version,
      ).toBe('0.2.0');
      expect(a.r.statusCode).toBe(200);
      const b = res();
      expect(
        controller.latest('windows', 'x86_64', '0.2.0', b.res),
      ).toBeUndefined();
      expect(b.r.statusCode).toBe(204);
    });

    it('refuses unknown platforms and versions', () => {
      expect(() =>
        controller.latest('plan9', 'x86_64', '0.1.0', res().res),
      ).toThrow(BadRequestException);
      expect(() =>
        controller.latest('windows', 'x86_64', '../../etc', res().res),
      ).toThrow(BadRequestException);
    });
  });
});
