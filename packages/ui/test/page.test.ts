import { render } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import { allZero, countText, moneyText } from '../src/page/format';
import BucketBar from '../src/page/BucketBar.svelte';
import FactList from '../src/page/FactList.svelte';
import Kpi from '../src/page/Kpi.svelte';
import { expectAccessible } from './axe';

describe('moneyText (UI-1 compact INR)', () => {
  it('compacts from one lakh and keeps the exact amount', () => {
    expect(moneyText('2112506.50')).toMatchObject({
      short: '₹21.1L',
      exact: '₹21,12,506.50',
      compacted: true,
    });
    expect(moneyText(34000000)?.short).toBe('₹3.4Cr');
    expect(moneyText(18400000000)?.short).toBe('₹1840Cr');
  });

  it('shows whole rupees below a lakh, paise only when asked', () => {
    expect(moneyText(98450)?.short).toBe('₹98,450');
    expect(moneyText(2104.13)?.short).toBe('₹2,104');
    expect(moneyText(2104.13, 'INR', { paise: true })?.short).toBe('₹2,104.13');
  });

  it('never compacts in a table column', () => {
    expect(moneyText('7402044.00', 'INR', { compactFrom: Infinity })?.short).toBe('₹74,02,044');
  });

  it('signs negatives with a real minus and passes unknowns through', () => {
    expect(moneyText(-150000)?.short).toBe('−₹1.5L');
    expect(moneyText(null)).toBeNull();
    expect(moneyText('')).toBeNull();
  });

  it('counts and zero checks', () => {
    expect(countText(1812)).toBe('1,812');
    expect(countText(null)).toBe('—');
    expect(allZero(['0.00', 0, null])).toBe(true);
    expect(allZero(['0.00', '12.00'])).toBe(false);
  });
});

describe('page parts', () => {
  it('BucketBar says every amount in text and leaves empty buckets out', async () => {
    const { container, getByRole } = render(BucketBar, {
      props: {
        label: 'What is owed, by days past due',
        total: 100,
        buckets: [
          { id: 'a', label: 'Not due yet', value: 60, display: '₹60', tone: 1, hatched: true },
          { id: 'b', label: '1–30 days late', value: 40, display: '₹40', tone: 'warning' },
          { id: 'c', label: 'Over 90 days', value: 0, display: '₹0', tone: 4 },
        ],
      },
    });
    expect(getByRole('figure', { name: 'What is owed, by days past due' })).toBeTruthy();
    const values = [...container.querySelectorAll('dd')].map((d) => d.textContent?.trim());
    expect(values).toHaveLength(2);
    expect(values[0]).toContain('₹60');
    expect(container.textContent).not.toContain('Over 90 days');
    await expectAccessible(container);
  });

  it('BucketBar with one bucket left draws the bar alone, no legend', () => {
    const { container } = render(BucketBar, {
      props: {
        label: 'Owed',
        total: 100,
        buckets: [
          { id: 'a', label: 'Not due yet', value: 100, display: '₹100', tone: 1, hatched: true },
          { id: 'b', label: '1–30 days late', value: 0, display: '₹0', tone: 'warning' },
        ],
      },
    });
    expect(container.querySelector('dl')).toBeNull();
  });

  it('FactList renders label and value pairs', async () => {
    const { container } = render(FactList, {
      props: {
        label: 'Product facts',
        facts: [
          { id: 'p', label: 'Price', value: '₹2,499' },
          { id: 's', label: 'In stock', value: '52 pcs', sub: '3 sold out', tone: 'warning' },
        ],
      },
    });
    expect(container.querySelectorAll('dt')).toHaveLength(2);
    expect(container.textContent).toContain('3 sold out');
    await expectAccessible(container);
  });

  it('Kpi: a zero that needs nothing is one quiet line, never a big figure', () => {
    const { container } = render(Kpi, {
      props: { label: 'Waiting for your approval', value: '0', quietLine: 'Nothing to approve' },
    });
    expect(container.querySelector('[data-quiet]')).toBeTruthy();
    expect(container.textContent).toContain('Nothing to approve');
    expect(container.textContent).not.toMatch(/0/);
  });

  it('Kpi: an action is a link at the bottom of the tile', () => {
    const { getByRole } = render(Kpi, {
      props: {
        label: 'On order',
        value: '₹4.8L',
        action: { href: '#pos', label: 'Open purchase orders' },
      },
    });
    expect(getByRole('link', { name: /Open purchase orders/ }).getAttribute('href')).toBe('#pos');
  });
});
