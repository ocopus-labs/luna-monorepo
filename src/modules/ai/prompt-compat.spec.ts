import { stripAssistantReasoning } from './prompt-compat';

/**
 * Cerebras 400s on `reasoning_content`, which `@ai-sdk/openai-compatible`
 * derives from a reasoning part on an assistant message. Every tool-calling
 * turn hit it, because step 2's prompt is step 1's response.
 */
describe('stripAssistantReasoning', () => {
  const reasoning = { type: 'reasoning', text: 'the user wants revenue' };
  const text = { type: 'text', text: 'Revenue was ₹4,200.' };
  const toolCall = {
    type: 'tool-call',
    toolCallId: 'call_1',
    toolName: 'get_revenue',
    input: {},
  };

  it('drops reasoning parts from an assistant turn', () => {
    const out = stripAssistantReasoning([
      { role: 'assistant', content: [reasoning, text] },
    ]);
    expect(out).toEqual([{ role: 'assistant', content: [text] }]);
  });

  it('keeps the tool call the reasoning was attached to', () => {
    const out = stripAssistantReasoning([
      { role: 'assistant', content: [reasoning, toolCall] },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: 'call_1' }],
      },
    ]);
    expect(out[0].content).toEqual([toolCall]);
    expect(out).toHaveLength(2);
  });

  it('drops reasoning-file parts too', () => {
    const out = stripAssistantReasoning([
      {
        role: 'assistant',
        content: [
          { type: 'reasoning-file', data: {}, mediaType: 'text/plain' },
          text,
        ],
      },
    ]);
    expect(out[0].content).toEqual([text]);
  });

  // A reasoning-only turn cannot carry a tool call, so nothing downstream is
  // orphaned — and an assistant message with empty content is its own 400.
  it('drops an assistant turn that was nothing but reasoning', () => {
    const out = stripAssistantReasoning([
      { role: 'user', content: [{ type: 'text', text: 'revenue?' }] },
      { role: 'assistant', content: [reasoning] },
    ]);
    expect(out).toEqual([
      { role: 'user', content: [{ type: 'text', text: 'revenue?' }] },
    ]);
  });

  it('leaves system, user and tool messages alone', () => {
    const prompt = [
      { role: 'system', content: 'You are an assistant.' },
      { role: 'user', content: [{ type: 'text', text: 'revenue?' }] },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: 'call_1' }],
      },
    ];
    expect(stripAssistantReasoning(prompt)).toEqual(prompt);
  });

  it('returns untouched assistant messages by reference', () => {
    const message = { role: 'assistant', content: [text] };
    expect(stripAssistantReasoning([message])[0]).toBe(message);
  });
});
