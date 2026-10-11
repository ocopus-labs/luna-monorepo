import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import Composer from '../src/assistant/Composer.svelte';
import MessageText from '../src/assistant/MessageText.svelte';
import ToolSteps, { toolStepsSummary } from '../src/assistant/ToolSteps.svelte';
import ApprovalCard, { approveLabel } from '../src/assistant/ApprovalCard.svelte';
import EnvelopeView from '../src/assistant/EnvelopeView.svelte';
import { formatValue, toEnvelope } from '../src/assistant/envelope';
import { parseMarkdown, safeHref } from '../src/assistant/markdown';
import AssistantHarness from './fixtures/AssistantHarness.svelte';
import { expectAccessible } from './axe';

describe('assistant primitives (assistant brief §5.0)', () => {
  it('renders accessibly', async () => {
    render(AssistantHarness);
    await expectAccessible();
  });
});

describe('Composer', () => {
  it('sends on Enter, not Shift+Enter', async () => {
    const onSend = vi.fn();
    render(Composer, { props: { value: 'hi', onSend } });
    const field = screen.getByRole('textbox', { name: 'Message the assistant' });
    await fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    await fireEvent.keyDown(field, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('does not send an empty message', async () => {
    const onSend = vi.fn();
    render(Composer, { props: { value: '   ', onSend } });
    await fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('a disabled reason replaces the placeholder and is described', () => {
    render(Composer, { props: { disabledReason: 'Answer the actions above first' } });
    const field = screen.getByRole('textbox');
    expect(field).toBeDisabled();
    expect(field).toHaveAttribute('placeholder', 'Answer the actions above first');
    expect(field).toHaveAccessibleDescription('Answer the actions above first');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('shows Stop while streaming', async () => {
    const onStop = vi.fn();
    render(Composer, { props: { value: 'x', streaming: true, onStop } });
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    await fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalled();
  });
});

describe('MessageText and markdown', () => {
  it('renders no raw HTML', () => {
    const { container } = render(MessageText, {
      props: { text: '<img src=x onerror=alert(1)> **bold**', origin: 'https://app.test' },
    });
    expect(container.querySelector('img')).toBeNull();
    expect(container.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });

  it('keeps same-origin links only', () => {
    expect(safeHref('/orders/1', null)).toBe('/orders/1');
    expect(safeHref('https://app.test/a?b=1', 'https://app.test')).toBe('/a?b=1');
    expect(safeHref('https://evil.test/a', 'https://app.test')).toBeNull();
    expect(safeHref('javascript:alert(1)', 'https://app.test')).toBeNull();
    expect(safeHref('//evil.test', 'https://app.test')).toBeNull();
    const { container } = render(MessageText, {
      props: { text: '[ours](/orders) and [theirs](https://evil.test)', origin: 'https://app.test' },
    });
    const links = container.querySelectorAll('a');
    expect(links).toHaveLength(1);
    expect(links[0].getAttribute('href')).toBe('/orders');
    expect(container.textContent).toContain('theirs');
  });

  it('parses lists and tables', () => {
    const blocks = parseMarkdown('- a\n- b\n\n| Item | Qty |\n|---|---:|\n| Dosa | 12 |');
    expect(blocks.map((b) => b.kind)).toEqual(['list', 'table']);
    const table = blocks[1];
    expect(table.kind === 'table' && table.numeric).toEqual([false, true]);
  });

  it('shows a caret only while streaming', () => {
    render(MessageText, { props: { text: 'Hello', streaming: true } });
    expect(screen.getByTestId('streaming-caret')).toBeInTheDocument();
  });

  it('no caret once finished', () => {
    render(MessageText, { props: { text: 'Hello' } });
    expect(screen.queryByTestId('streaming-caret')).toBeNull();
  });
});

describe('ToolSteps', () => {
  it('summarises tools and resources', () => {
    expect(
      toolStepsSummary([
        { id: '1', label: 'a', state: 'done', resource: 'Orders' },
        { id: '2', label: 'b', state: 'done', resource: 'Menu' },
        { id: '3', label: 'c', state: 'done', resource: 'Orders' },
      ]),
    ).toBe('Used 3 tools · Orders, Menu');
  });

  it('expands into rows with state words', async () => {
    render(ToolSteps, {
      props: {
        steps: [
          { id: '1', label: 'Read orders', state: 'done' },
          { id: '2', label: 'Cancel order', state: 'refused' },
          { id: '3', label: 'Read menu', state: 'failed', detail: 'Boom' },
        ],
      },
    });
    await fireEvent.click(screen.getByRole('button', { expanded: false }));
    expect(screen.getByText('Not allowed for your role')).toBeInTheDocument();
    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(screen.getByText('Boom')).toBeInTheDocument();
  });

  it('shows the live step while one runs', () => {
    render(ToolSteps, {
      props: { steps: [{ id: '1', label: "Looking up today's orders", state: 'running' }] },
    });
    expect(screen.getByRole('button').textContent).toContain("Looking up today's orders…");
  });
});

describe('ApprovalCard (assistant brief §5.4)', () => {
  it('labels the approve button with the action', () => {
    expect(approveLabel('Cancel order ORD-1043 (₹1,240, table 6)', 'cancel order')).toBe(
      'Cancel order ORD-1043',
    );
    expect(approveLabel('Refund ₹450.00 to order #1043.', 'refund')).toBe(
      'Refund ₹450.00 to order #1043',
    );
    expect(approveLabel('', 'update stock')).toBe('Run update stock');
  });

  it("puts Don't do it first and focuses it", () => {
    render(ApprovalCard, {
      props: { consequence: 'Cancel order ORD-1043', toolLabel: 'cancel order', autofocus: true },
    });
    const buttons = screen.getAllByRole('button');
    expect(buttons[0]).toHaveTextContent("Don't do it");
    expect(document.activeElement).toBe(buttons[0]);
    expect(screen.getByRole('button', { name: 'Cancel order ORD-1043' })).toBeInTheDocument();
    expect(screen.queryByText(/approve all|always allow/i)).toBeNull();
  });

  it('high severity warns and uses the destructive variant', () => {
    render(ApprovalCard, {
      props: { consequence: 'Refund ₹450 to order #1043', toolLabel: 'refund', severity: 'high' },
    });
    expect(screen.getByText("This can't be undone.")).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refund ₹450 to order #1043' }).className).toMatch(
      /bg-destructive/,
    );
  });

  it('Enter on the card does nothing', async () => {
    const onApprove = vi.fn();
    render(ApprovalCard, { props: { consequence: 'x', toolLabel: 'x', onApprove } });
    await fireEvent.keyDown(screen.getByRole('group'), { key: 'Enter' });
    expect(onApprove).not.toHaveBeenCalled();
  });

  it('locks both buttons while sending', () => {
    render(ApprovalCard, { props: { consequence: 'x', toolLabel: 'x', state: 'sending' } });
    for (const b of screen.getAllByRole('button')) expect(b).toBeDisabled();
    expect(screen.getByText('Sending…')).toBeInTheDocument();
    expect(screen.getByRole('group')).toHaveAttribute('aria-busy', 'true');
  });

  it.each([
    ['running', 'You approved · 14:32 · Running…'],
    ['done', 'You approved · 14:32 · Done'],
    ['declined', 'You declined · 14:32'],
    ['answered-elsewhere', 'This was already answered'],
    ['not-answerable', 'Not answered in this copy'],
  ] as const)('collapses to a row when %s', (state, text) => {
    render(ApprovalCard, {
      props: { consequence: 'Cancel order', toolLabel: 'x', state, answeredAt: '14:32' },
    });
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByTestId('approval-row').textContent?.replace(/\s+/g, ' ')).toContain(text);
  });

  it('shows the server error after a failed approval, with no retry', () => {
    render(ApprovalCard, {
      props: { consequence: 'Cancel order', toolLabel: 'x', state: 'failed', error: 'Order already paid' },
    });
    expect(screen.getByText(/Failed: Order already paid/)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('EnvelopeView', () => {
  it('formats money in major units from Decimal strings', () => {
    const ctx = { currency: 'INR', timeZone: 'Asia/Kolkata' };
    expect(formatValue('450.00', 'money', ctx)).toBe('₹450.00');
    expect(formatValue(1240, 'money', ctx)).toBe('₹1,240.00');
    expect(formatValue(true, 'boolean', ctx)).toBe('Yes');
    expect(formatValue('in_progress', 'status', ctx)).toBe('In progress');
  });

  it('detects envelopes structurally', () => {
    expect(toEnvelope({ kind: 'table', columns: [] })).toBeNull();
    expect(toEnvelope({ kind: 'table', columns: [], rows: [] })?.kind).toBe('table');
    expect(toEnvelope({ kind: 'dine_in', name: 'x' })).toBeNull();
  });

  it('renders a table with dotted keys', () => {
    render(EnvelopeView, {
      props: {
        output: {
          kind: 'table',
          columns: [
            { key: 'orderNumber', label: 'Order' },
            { key: 'pricing.total', label: 'Total', format: 'money' },
          ],
          rows: [{ orderNumber: 'ORD-1', pricing: { total: '99.50' } }],
        },
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
      },
    });
    expect(screen.getByText('₹99.50')).toBeInTheDocument();
  });

  it('falls back to JSON for unknown shapes', () => {
    const { container } = render(EnvelopeView, {
      props: { output: { hello: 'world' }, currency: 'INR', timeZone: 'Asia/Kolkata' },
    });
    expect(container.querySelector('pre')?.textContent).toContain('"hello"');
  });

  it('a series without a chart renders its table', () => {
    render(EnvelopeView, {
      props: {
        output: { kind: 'series', unit: 'count', points: [{ t: '14:00', v: 3 }] },
        currency: 'INR',
        timeZone: 'Asia/Kolkata',
      },
    });
    expect(screen.getByText('14:00')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });
});
