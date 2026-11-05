import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Kotlin shell and the web/domain sides name the same things in two
 * languages; these fail when one side moves without the other.
 */
const root = join(__dirname, '..');
const kotlin = (p: string) =>
  readFileSync(join(root, 'android/app/src/main/java/com/ocopuslabs/mobile', p), 'utf8');

describe('native shell parity', () => {
  it('creates exactly the notification channels the API targets (@ocopus/domain push.ts)', () => {
    const domain = readFileSync(join(root, '../../packages/domain/src/push.ts'), 'utf8');
    const block = domain.slice(domain.indexOf('ANDROID_NOTIFICATION_CHANNELS = ['));
    const domainIds = [...block.slice(0, block.indexOf('] as const')).matchAll(/id: '([a-z]+)'/g)]
      .map((m) => m[1])
      .sort();
    const nativeIds = [...kotlin('notify/NotificationChannels.kt').matchAll(/Channel\("([a-z]+)"/g)]
      .map((m) => m[1])
      .sort();
    expect(domainIds.length).toBeGreaterThan(0);
    expect(nativeIds).toEqual(domainIds);
  });

  it('opens only the launch targets the web layer allow-lists (shell.ts LAUNCH_TARGETS)', () => {
    const web = readFileSync(join(root, '../web/src/lib/native/shell.ts'), 'utf8');
    const list = /LAUNCH_TARGETS = \[([^\]]*)\]/.exec(web)?.[1] ?? '';
    const webTargets = [...list.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).sort();
    const nativeTargets = [
      ...kotlin('shortcuts/LaunchTarget.kt').matchAll(/[A-Z_]+\("([a-z-]+)"\)/g),
    ]
      .map((m) => m[1])
      .sort();
    expect(nativeTargets).toEqual(webTargets);
  });

  it('asks for foreground location only, never background or all-packages visibility', () => {
    const manifest = readFileSync(join(root, 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('android.permission.ACCESS_COARSE_LOCATION');
    expect(manifest).not.toContain('android.permission.ACCESS_BACKGROUND_LOCATION');
    expect(manifest).not.toContain('android.permission.QUERY_ALL_PACKAGES');
  });
});
