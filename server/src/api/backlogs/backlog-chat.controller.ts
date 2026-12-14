import { Body, Controller, Get, Headers, Param, Post } from '@nestjs/common';
import Joi from 'joi';
import { Actor } from '../../auth/guard/actor.decorator';
import type { BacklogChatView, PostBacklogMessageBody } from '../../contract/backlog/chat';
import { input } from '../../core/input/pipe';
import { BacklogChatService } from './backlog-chat.service';

export const postBody = Joi.object({
  text: Joi.string().required(),
  attachments: Joi.array().items(Joi.string()),
}).required();
const backlogName = Joi.string().min(1);

@Controller('backlogs')
export class BacklogChatController {
  constructor(private readonly chat: BacklogChatService) {}

  @Post(':name/messages')
  post(
    @Actor() actor: string | null,
    @Param('name', input(backlogName)) name: string,
    @Body(input(postBody)) body: PostBacklogMessageBody,
    @Headers('idempotency-key') idempotencyKey?: string,
  ): Promise<BacklogChatView> {
    return this.chat.post(actor, name, body.text, idempotencyKey, body.attachments);
  }

  @Get(':name/messages')
  messages(@Param('name', input(backlogName)) name: string): Promise<BacklogChatView> {
    return this.chat.chat(name);
  }

  @Post(':name/turns/resume')
  resume(@Actor() actor: string | null, @Param('name', input(backlogName)) name: string): Promise<BacklogChatView> {
    return this.chat.resume(actor, name);
  }
}
