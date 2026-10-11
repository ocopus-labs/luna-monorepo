import {
  INVALID_TOOL_CALL_MESSAGE,
  STREAM_ERROR_MESSAGE,
  ToolExecutionFailure,
  streamErrorText,
} from './stream-error';

describe('streamErrorText', () => {
  it("keeps a tool's own failure on the tool step", () => {
    expect(streamErrorText(new ToolExecutionFailure('Order not found'))).toBe(
      'Order not found',
    );
  });

  it('gives an invalid tool call a fixed sentence', () => {
    const err = new Error('raw zod dump with the input');
    err.name = 'AI_InvalidToolInputError';
    expect(streamErrorText(err)).toBe(INVALID_TOOL_CALL_MESSAGE);
  });

  it('reports anything else as a coded provider error, never its text', () => {
    const text = streamErrorText(new Error('upstream said: <prompt echo>'));
    expect(JSON.parse(text)).toEqual({
      code: 'PROVIDER_ERROR',
      message: STREAM_ERROR_MESSAGE,
    });
    expect(text).not.toContain('prompt echo');
  });
});
