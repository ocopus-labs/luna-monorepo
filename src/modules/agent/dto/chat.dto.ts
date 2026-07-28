import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsISO8601,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { MAX_TITLE_LENGTH } from './session.dto';

/**
 * The one message the client is allowed to contribute to a turn.
 *
 * `parts` is left untyped: the AI SDK owns the UIMessage part shape and
 * `convertToModelMessages` validates it, so mirroring it here would create a
 * second definition to keep in sync with every SDK release.
 */
export class ChatMessageDto {
  /** Client-generated id. Ignored for user turns — the server mints its own. */
  @IsOptional()
  @IsString()
  id?: string;

  /**
   * `assistant` is accepted only as an approval continuation: the SDK re-sends
   * the pending assistant message once the operator has answered. Everything in
   * it except the approval responses is discarded server-side.
   */
  @IsIn(['user', 'assistant'])
  role: 'user' | 'assistant';

  @IsArray()
  parts: unknown[];
}

export class AgentChatDto {
  /**
   * Absent on a plain regeneration, where the question being re-asked is
   * already the last thing in the transcript.
   */
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ChatMessageDto)
  message?: ChatMessageDto;

  /**
   * Re-run the thread from this message (B4).
   *
   * Sent alone it means "do that again"; sent alongside a `message` it means
   * edit-and-resend, and the named turn is replaced by the one attached.
   *
   * Declared here in v1–v1.2 and dropped on the floor by the controller, so a
   * client asking to regenerate got an ordinary new turn with no sign its
   * request had been ignored. It was removed rather than left as a lie; this is
   * the batch that makes it true.
   */
  @IsOptional()
  @IsString()
  regenerateFromMessageId?: string;

  /** Provider override from the model picker, for this turn only. */
  @IsOptional()
  @IsString()
  providerSlug?: string;
}

/**
 * Fork a thread at a message, so a different line of questioning can be
 * explored without losing the one in hand.
 */
export class BranchSessionDto {
  @IsString()
  @IsNotEmpty()
  messageId: string;

  /** Omit to inherit the source thread's title. */
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_TITLE_LENGTH)
  title?: string;
}

/**
 * A thumbs up or down on one assistant answer.
 *
 * `note` is capped well below a free-text field's usual allowance: it is a
 * quick "this was wrong because…", and the column is read by whoever reviews
 * assistant quality, not by the model.
 */
export class MessageFeedbackDto {
  @IsIn(['up', 'down'])
  rating: 'up' | 'down';

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  note?: string;
}

/** `GET /usage` — whose usage, over what range. */
export class UsageQueryDto {
  /** ISO date (YYYY-MM-DD). Defaults to 29 days before `to`. */
  @IsOptional()
  @IsISO8601()
  from?: string;

  /** ISO date (YYYY-MM-DD). Defaults to today in the business's timezone. */
  @IsOptional()
  @IsISO8601()
  to?: string;

  /**
   * `business` aggregates every operator and is restricted to the roles that
   * carry the bill; it reports totals only and never names who spent what.
   */
  @IsOptional()
  @IsIn(['me', 'business'])
  scope?: 'me' | 'business';
}
