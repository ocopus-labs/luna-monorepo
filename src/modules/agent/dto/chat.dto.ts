import { Type } from 'class-transformer';
import {
  IsArray,
  IsIn,
  IsObject,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';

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
  @IsObject()
  @ValidateNested()
  @Type(() => ChatMessageDto)
  message: ChatMessageDto;

  /** Provider override from the model picker, for this turn only. */
  @IsOptional()
  @IsString()
  providerSlug?: string;
}

/*
 * `regenerateFromMessageId` is deliberately absent until B4 implements it.
 *
 * It was declared here first, and `whitelist: true` therefore accepted it and
 * the controller then dropped it on the floor — a client asking to regenerate
 * got an ordinary new turn with no indication its request had been ignored. A
 * field accepted and silently discarded is worse than a 400; with it removed,
 * the validation pipe strips it and the behaviour is at least honest.
 */
