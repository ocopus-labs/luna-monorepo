import { planRegeneration, type RegenerationTurn } from './regeneration';

/** A thread: question, answer, question, answer. */
const THREAD: RegenerationTurn[] = [
  { id: 'm-1', role: 'user' },
  { id: 'm-2', role: 'assistant' },
  { id: 'm-3', role: 'user' },
  { id: 'm-4', role: 'assistant' },
];

describe('planRegeneration', () => {
  describe('regenerating an answer', () => {
    it('drops the answer and restarts from the question before it', () => {
      const plan = planRegeneration(THREAD, 'm-4', false);

      expect(plan).toEqual({ outcome: 'proceed', kept: 3, inclusive: true });
    });

    it('drops everything after it too', () => {
      // Re-answering the first exchange discards the second entirely: the
      // conversation that followed was a reply to an answer that no longer
      // exists.
      const plan = planRegeneration(THREAD, 'm-2', false);

      expect(plan).toEqual({ outcome: 'proceed', kept: 1, inclusive: true });
    });
  });

  describe('regenerating a question', () => {
    it('keeps the question and drops only what followed', () => {
      // The named turn *is* the prompt, so superseding it would leave nothing
      // to send.
      const plan = planRegeneration(THREAD, 'm-3', false);

      expect(plan).toEqual({ outcome: 'proceed', kept: 3, inclusive: false });
    });

    it('re-asks the very first question with nothing kept before it', () => {
      const plan = planRegeneration(THREAD, 'm-1', false);

      expect(plan).toEqual({ outcome: 'proceed', kept: 1, inclusive: false });
    });
  });

  describe('edit and resend', () => {
    it('drops the question being edited so the replacement takes its place', () => {
      const plan = planRegeneration(THREAD, 'm-3', true);

      expect(plan).toEqual({ outcome: 'proceed', kept: 2, inclusive: true });
    });

    it('allows editing the first turn, leaving an empty history', () => {
      // Legitimate: the operator is supplying the whole prompt themselves, so
      // there is nothing for the emptiness check to protect against.
      const plan = planRegeneration(THREAD, 'm-1', true);

      expect(plan).toEqual({ outcome: 'proceed', kept: 0, inclusive: true });
    });

    it('drops an answer and replaces it with a question', () => {
      const plan = planRegeneration(THREAD, 'm-2', true);

      expect(plan).toEqual({ outcome: 'proceed', kept: 1, inclusive: true });
    });
  });

  describe('refusals', () => {
    it('refuses a message that is not in the thread', () => {
      expect(planRegeneration(THREAD, 'm-nope', false)).toEqual({
        outcome: 'refused',
        code: 'MESSAGE_NOT_FOUND',
      });
    });

    it('refuses to re-answer a thread that opens with an assistant turn', () => {
      // Nothing survives, so there would be no prompt — sending an empty
      // conversation returns an answer to a question the operator never wrote.
      const orphan: RegenerationTurn[] = [{ id: 'a-1', role: 'assistant' }];

      expect(planRegeneration(orphan, 'a-1', false)).toEqual({
        outcome: 'refused',
        code: 'NOTHING_TO_REGENERATE',
      });
    });

    it('refuses when the surviving history ends on an assistant turn', () => {
      // Should not occur in a well-formed thread, but a superseded turn in the
      // middle can leave two answers adjacent. Regenerating the second would
      // send a history the model has already replied to.
      const odd: RegenerationTurn[] = [
        { id: 'x-1', role: 'user' },
        { id: 'x-2', role: 'assistant' },
        { id: 'x-3', role: 'assistant' },
      ];

      expect(planRegeneration(odd, 'x-3', false)).toEqual({
        outcome: 'refused',
        code: 'NOTHING_TO_REGENERATE',
      });
    });

    it('still allows an edit-and-resend on that same odd thread', () => {
      const odd: RegenerationTurn[] = [
        { id: 'x-1', role: 'user' },
        { id: 'x-2', role: 'assistant' },
        { id: 'x-3', role: 'assistant' },
      ];

      expect(planRegeneration(odd, 'x-3', true)).toEqual({
        outcome: 'proceed',
        kept: 2,
        inclusive: true,
      });
    });

    it('refuses an empty thread', () => {
      expect(planRegeneration([], 'm-1', false)).toEqual({
        outcome: 'refused',
        code: 'MESSAGE_NOT_FOUND',
      });
    });
  });
});
