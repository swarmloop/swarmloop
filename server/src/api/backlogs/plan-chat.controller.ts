import { Body, Controller, Headers, Param, Post, Res } from '@nestjs/common';
import Joi from 'joi';
import { Actor } from '../../auth/guard/actor.decorator';
import type { FlowView } from '../../contract/api';
import type { PlanChatBody } from '../../contract/backlog/plan-chat';
import { input } from '../../core/input/pipe';
import { acceptedWhenTaken, type DispatchAnswer } from '../run-commands/run-command-dispatch';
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
  async send(
    @Param('key', input(Joi.string().min(1))) key: string,
    @Body(input(planChatBody)) body: PlanChatBody,
    @Res({ passthrough: true }) response: { status(code: number): void },
    @Actor() actor: string | null,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<DispatchAnswer<FlowView>> {
    const author = actor && actor !== 'machine' ? actor : null;
    const answer = await this.planChat.send(key, body.message, author, idempotencyKey, body.attachments);
    acceptedWhenTaken(response, answer);
    return answer;
  }
}
