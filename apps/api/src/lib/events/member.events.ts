/**
 * A membership changed (BE-READ-05, read-layer-brief §5.1): a member's role,
 * permissions or status in a business moved, or they were removed. The order
 * gateway sends `member:changed {businessId}` to the member's own room
 * (`user:<id>`, every socket of theirs on every instance) so their devices
 * wipe that business's saved data at once instead of on the next 403. Ids
 * only: the client reloads the context to learn the new role.
 */
export const MEMBER_CHANGED_EVENT = 'member.changed';

export class MemberChangedEvent {
  constructor(
    public readonly userId: string,
    public readonly businessId: string,
    /** Removed or suspended: the member's sockets also leave the business room. */
    public readonly lostAccess: boolean,
  ) {}
}

interface Emitter {
  emit(event: string, payload: unknown): unknown;
}

/** Fire-and-forget after the change committed; never throws. */
export function emitMemberChanged(
  emitter: Emitter | undefined,
  userId: string,
  businessId: string,
  lostAccess = false,
): void {
  try {
    emitter?.emit(
      MEMBER_CHANGED_EVENT,
      new MemberChangedEvent(userId, businessId, lostAccess),
    );
  } catch {
    // A missed signal only delays the wipe until the next 403.
  }
}
