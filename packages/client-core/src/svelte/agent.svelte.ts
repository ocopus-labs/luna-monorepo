import { createSubscriber } from 'svelte/reactivity';
import type { AgentThread } from '../agent/thread';

/**
 * Rune binding for an `AgentThread`: reading `view.thread` inside a template
 * or `$derived` re-runs whenever the thread changes. The thread itself is
 * framework-free and owned by the business's `AgentStore`.
 */
export function threadView(thread: () => AgentThread): { readonly thread: AgentThread } {
  let subscribed: AgentThread | null = null;
  let subscribe = createSubscriber((update) => thread().subscribe(update));
  return {
    get thread() {
      const t = thread();
      if (t !== subscribed) {
        subscribed = t;
        subscribe = createSubscriber((update) => t.subscribe(update));
      }
      subscribe();
      return t;
    },
  };
}
