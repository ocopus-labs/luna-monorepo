import { MODULE_METADATA } from '@nestjs/common/constants';
import { AppModule } from './app.module';
import { ALL_PACKS, PACK_MODULES, importsForPacks } from './app-packs';

/**
 * BND-3: `AppModule.forPacks(ALL_PACKS)` must be today's AppModule exactly,
 * and the pack lists must be the dependency-cruiser pack layers.
 */
const meta = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { LAYERS } = require('../.dependency-cruiser.cjs') as {
  LAYERS: Record<string, string[]>;
};

describe('AppModule.forPacks (BND-3)', () => {
  const full = meta(MODULE_METADATA.IMPORTS, AppModule);

  it('with every pack imports exactly what AppModule imports, in order', () => {
    const packed = AppModule.forPacks(ALL_PACKS);
    expect(meta(MODULE_METADATA.IMPORTS, packed)).toEqual(full);
    // Identity, element by element (toEqual alone would accept look-alikes).
    meta(MODULE_METADATA.IMPORTS, packed).forEach((m, i) =>
      expect(m).toBe(full[i]),
    );
    for (const key of [
      MODULE_METADATA.CONTROLLERS,
      MODULE_METADATA.PROVIDERS,
      MODULE_METADATA.EXPORTS,
    ]) {
      expect(meta(key, packed)).toEqual(meta(key, AppModule));
    }
  });

  it('with no packs drops every pack module and nothing else', () => {
    const core = meta(MODULE_METADATA.IMPORTS, AppModule.forPacks([]));
    const packModules = new Set<unknown>(Object.values(PACK_MODULES).flat());
    expect(core).toEqual(full.filter((m) => !packModules.has(m)));
    expect(core.length).toBe(full.length - packModules.size);
  });

  it.each(ALL_PACKS)('%s adds only its own modules to core', (pack) => {
    const imports = meta(MODULE_METADATA.IMPORTS, AppModule.forPacks([pack]));
    const core = meta(MODULE_METADATA.IMPORTS, AppModule.forPacks([]));
    expect(imports.filter((m) => !core.includes(m))).toEqual(
      full.filter((m) => (PACK_MODULES[pack] as unknown[]).includes(m)),
    );
  });

  it('every pack module is one AppModule imports', () => {
    for (const m of Object.values(PACK_MODULES).flat()) {
      expect(full).toContain(m);
    }
  });

  it('refuses an unknown pack', () => {
    expect(() => importsForPacks<unknown>([], ['gym' as never])).toThrow(
      /Unknown pack/,
    );
  });

  it.each([
    ['restaurant', 'pack-restaurant'],
    ['salon', 'pack-salon'],
  ] as const)(
    '%s modules are the %s layer of .dependency-cruiser.cjs',
    (pack, layer) => {
      // The Nest modules AppModule imports from each directory of the layer.
      const fromLayer = LAYERS[layer].flatMap((dir) => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const barrel = require(`src/modules/${dir}`) as Record<string, unknown>;
        return Object.values(barrel).filter((v) => full.includes(v));
      });
      expect(new Set(PACK_MODULES[pack])).toEqual(new Set(fromLayer));
    },
  );

  it('the only boot packs are restaurant, salon and retail (no retail layer yet)', () => {
    expect(Object.keys(LAYERS).filter((l) => l.startsWith('pack-'))).toEqual([
      'pack-restaurant',
      'pack-salon',
    ]);
    expect(PACK_MODULES.retail).toEqual([]);
  });
});
