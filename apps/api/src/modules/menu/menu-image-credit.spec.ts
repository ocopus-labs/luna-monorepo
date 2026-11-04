import { applyImageCredit } from './menu-catalog.util';
import type { MenuItem } from './interfaces';

const item = (over: Partial<MenuItem> = {}): MenuItem =>
  ({
    id: 'i1',
    name: 'Nutella',
    price: 1,
    categoryId: 'c',
    isAvailable: true,
    ...over,
  }) as MenuItem;
const CREDIT = 'Open Food Facts contributors, CC BY-SA';

describe('applyImageCredit (scan product suggestion)', () => {
  it('a new photo takes the credit sent with it', () => {
    const i = item({ image: 'https://x/a.webp' });
    applyImageCredit(i, { imageCredit: ` ${CREDIT} ` }, 'https://x/a.webp');
    expect(i.imageCredit).toBe(CREDIT);
  });

  it('a new photo without a credit clears the old one (our own photo)', () => {
    const i = item({ image: 'https://x/b.webp', imageCredit: CREDIT });
    applyImageCredit(i, {}, 'https://x/b.webp');
    expect(i.imageCredit).toBeUndefined();
  });

  it('removing the photo removes its credit', () => {
    const i = item({ imageCredit: CREDIT });
    applyImageCredit(i, { imageCredit: CREDIT }, null);
    expect(i.imageCredit).toBeUndefined();
  });

  it('an untouched photo keeps its credit unless one is sent', () => {
    const kept = item({ image: 'https://x/a.webp', imageCredit: CREDIT });
    applyImageCredit(kept, {}, undefined);
    expect(kept.imageCredit).toBe(CREDIT);
    applyImageCredit(kept, { imageCredit: null }, undefined);
    expect(kept.imageCredit).toBeUndefined();
  });

  it('never keeps a credit without a photo', () => {
    const i = item();
    applyImageCredit(i, { imageCredit: CREDIT }, undefined);
    expect(i.imageCredit).toBeUndefined();
  });
});
