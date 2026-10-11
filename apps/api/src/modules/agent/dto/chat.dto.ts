import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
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
 * The one message the client is allowed to contribute to a turn: a user
 * question (contract v1.7).
 *
 * `parts` is checked by `validateUserParts` (text only, size-capped) rather
 * than by decorators, so the refusal carries `INVALID_MESSAGE_PARTS` instead of
 * a codeless validation 400. `role` stays a free string here for the same
 * reason: `assistant` was the v1.6 approval channel and is now refused with
 * that code.
 */
export class ChatMessageDto {
  /** Client-generated id. Ignored — the server mints its own. */
  @IsOptional()
  @IsString()
  id?: string;

  /** Always `user` from v1.7. */
  @IsString()
  role: string;

  @IsArray()
  parts: unknown[];
}

/** One answer to a pending approval (BE-AI-02). */
export class ChatApprovalDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  toolCallId: string;

  @IsBoolean()
  approved: boolean;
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

  /**
   * Answers to the trailing turn's pending approvals (v1.7). Sent alone: the
   * server builds the answered tool parts from its own stored copy, so nothing
   * else about the turn is read from the client.
   */
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => ChatApprovalDto)
  approvals?: ChatApprovalDto[];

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

/** `POST /consent` — acknowledge exactly the disclosure that was shown. */
export class AgentConsentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  version: string;

  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  providers: string[];
}
