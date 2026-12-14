import { Body, Controller, Headers, Param, Post } from '@nestjs/common';
import Joi from 'joi';
import { Actor } from '../../auth/guard/actor.decorator';
import type { FlowView } from '../../contract/api';
import type { CommandReceipt } from '../../contract/commands/command';
import type { PlanChatBody } from '../../contract/backlog/plan-chat';
import { input } from '../../core/input/pipe';
import { PlanChatService } from './plan-chat.service';

export const planChatBody = Joi.object({
  message: Joi.string().required(),
  attachments: Joi.array().items(Joi.string()),
}).required();

@Controller()
export class PlanChatController {
  constructor(private readonly planChat: PlanChatService) {}

  /** A message to the planner of the run, from the person the request acts for. */
  @Post('runs/:key/plan-chat')
  send(
    @Param('key', input(Joi.string().min(1))) key: string,
    @Body(input(planChatBody)) body: PlanChatBody,
    @Actor() actor: string | null,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<FlowView & CommandReceipt> {
    const author = actor && actor !== 'machine' ? actor : null;
    return this.planChat.send(key, body.message, author, idempotencyKey, body.attachments);
  }
}
