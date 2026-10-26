// A bare `@SkipThrottle()` only skips a throttler tier named `default`; this
// app's per-IP tiers are named, so the bare form silently skips nothing.
// `@SkipIpThrottle()` names every tier from the same list `AppModule` registers.
jest.mock('@thallesp/nestjs-better-auth', () => ({
  AllowAnonymous: () => () => undefined,
  OptionalAuth: () => () => undefined,
  Session: () => () => undefined,
  Roles: () => () => undefined,
  Hook: () => () => undefined,
  BeforeHook: () => () => undefined,
  AfterHook: () => () => undefined,
  AuthGuard: class AuthGuard {},
}));
jest.mock('../../../modules/sync/sync.service', () => ({
  SyncService: class SyncService {},
}));

import 'reflect-metadata';
import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';
import { SkipThrottle } from '@nestjs/throttler';
import {
  IP_THROTTLE_TIERS,
  SKIP_IP_THROTTLE,
  SkipIpThrottle,
} from './skip-ip-throttle.decorator';
import { ACTOR_THROTTLE_KEY } from '../guards/actor-throttler.guard';
import { SyncController } from '../../../modules/sync/sync.controller';

/** `@nestjs/throttler`'s skip metadata prefix (`THROTTLER_SKIP`, not exported). */
const THROTTLER_SKIP = 'THROTTLER:SKIP';

const SRC = join(__dirname, '..', '..', '..');

function skippedTiers(target: object): string[] {
  return IP_THROTTLE_TIERS.map(({ name }) => name).filter(
    (name) => Reflect.getMetadata(THROTTLER_SKIP + name, target) === true,
  );
}

const ALL_TIERS = IP_THROTTLE_TIERS.map(({ name }) => name);

describe('SkipIpThrottle', () => {
  it('the tier list is the one AppModule registers', () => {
    const appModule = readFileSync(join(SRC, 'app.module.ts'), 'utf8');
    expect(appModule).toMatch(/throttlers:\s*IP_THROTTLE_TIERS\b/);
    expect(new Set(ALL_TIERS).size).toBe(ALL_TIERS.length);
    expect(ALL_TIERS.length).toBeGreaterThan(0);
  });

  it('SKIP_IP_THROTTLE names every configured tier', () => {
    expect(Object.keys(SKIP_IP_THROTTLE).sort()).toEqual([...ALL_TIERS].sort());
    expect(Object.values(SKIP_IP_THROTTLE).every((v) => v === true)).toBe(true);
  });

  it('marks every tier skipped on a class and on a method', () => {
    @SkipIpThrottle()
    class OnClass {}
    class OnMethod {
      @SkipIpThrottle()
      handler() {}
    }
    expect(skippedTiers(OnClass)).toEqual(ALL_TIERS);
    // eslint-disable-next-line @typescript-eslint/unbound-method
    expect(skippedTiers(OnMethod.prototype.handler)).toEqual(ALL_TIERS);
  });

  it('a bare @SkipThrottle() skips none of them (the bug this guards)', () => {
    @SkipThrottle()
    class Bare {}
    expect(skippedTiers(Bare)).toEqual([]);
  });

  it('the offline sync drain skips every tier but keeps its device budget', () => {
    expect(skippedTiers(SyncController)).toEqual(ALL_TIERS);
    expect(
      Reflect.getMetadata(
        ACTOR_THROTTLE_KEY,
        // eslint-disable-next-line @typescript-eslint/unbound-method
        SyncController.prototype.commands,
      ),
    ).toMatchObject({ scope: 'offline-sync', by: 'device' });
  });

  it('no source file uses a bare or partial @SkipThrottle', () => {
    const offenders: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) {
          walk(path);
          continue;
        }
        if (!path.endsWith('.ts') || path.endsWith('.spec.ts')) continue;
        const source = readFileSync(path, 'utf8')
          // Comments may mention the bare form.
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/\/\/.*$/gm, '');
        for (const match of source.matchAll(/SkipThrottle\(([^)]*)\)/g)) {
          const args = match[1].trim();
          if (args === '{ ...SKIP_IP_THROTTLE }') continue;
          const covered =
            args.startsWith('{') &&
            ALL_TIERS.every((tier) =>
              new RegExp(`\\b${tier}\\s*:\\s*true\\b`).test(args),
            );
          if (!covered) {
            offenders.push(`${relative(SRC, path)}: SkipThrottle(${args})`);
          }
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});
