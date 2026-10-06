import axe from 'axe-core';
import { expect } from 'vitest';

/**
 * axe in jsdom (PRD 00 `FND-FR-87`): any serious or critical violation fails.
 * Colour contrast needs real layout and is checked in Storybook (addon-a11y)
 * and Playwright instead; `region` is a page-level rule that doesn't apply to
 * an isolated component.
 */
export async function expectAccessible(node: Element = document.body): Promise<void> {
  const result = await axe.run(node, {
    rules: {
      'color-contrast': { enabled: false },
      region: { enabled: false },
    },
  });
  const serious = result.violations.filter(
    (v) => v.impact === 'serious' || v.impact === 'critical',
  );
  expect(
    serious.map((v) => `${v.id}: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`),
  ).toEqual([]);
}
