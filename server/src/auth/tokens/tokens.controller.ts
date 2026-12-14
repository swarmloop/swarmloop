import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  NotFoundException,
  Param,
  Post,
} from '@nestjs/common';
import type {
  CreatedTokenView,
  CreateTokenBody,
  CurrentTokenView,
  TokensView,
  TokenView,
  UseTokenBody,
} from '../../contract/people/people';
import { input } from '../../core/input/pipe';
import { Actor, ActorVia } from '../guard/actor.decorator';
import { createTokenBody, tokenIdParam, useTokenBody } from '../route-inputs';
import { bearerOf, type Via } from '../sessions/auth.service';
import { PersonalTokens } from './personal-tokens.service';

/** Only a signed-in browser session makes a token: no token can make another, and no route makes one without a person. */
function sessionPerson(actor: string | null, via: Via | null): string {
  if (!actor || via !== 'session') {
    throw new ForbiddenException('a token cannot make a token: sign in to the dashboard');
  }
  return actor;
}

function tokenPerson(actor: string | null, via: Via | null): string {
  if (!actor || via !== 'token') {
    throw new BadRequestException('only a token can do this: send it as the bearer');
  }
  return actor;
}

/** A person's own API tokens. */
@Controller('tokens')
export class TokensController {
  constructor(private readonly tokens: PersonalTokens) {}

  @Get()
  async list(@Actor() actor: string | null): Promise<TokensView> {
    return { tokens: await this.tokens.list(actor ?? '') };
  }

  @Post()
  create(
    @Actor() actor: string | null,
    @ActorVia() via: Via | null,
    @Body(input(createTokenBody)) body: CreateTokenBody,
  ): Promise<CreatedTokenView> {
    const login = sessionPerson(actor, via);
    return this.tokens.create(login, body.name, body.expiresInDays);
  }

  /** A token value made elsewhere, stored under the person's name. */
  @Post('existing')
  use(
    @Actor() actor: string | null,
    @ActorVia() via: Via | null,
    @Body(input(useTokenBody)) body: UseTokenBody,
  ): Promise<TokenView> {
    const login = sessionPerson(actor, via);
    return this.tokens.adopt(login, body.name, body.value, body.expiresInDays);
  }

  @Get('current')
  async current(
    @Actor() actor: string | null,
    @ActorVia() via: Via | null,
    @Headers('authorization') authorization?: string,
  ): Promise<CurrentTokenView> {
    tokenPerson(actor, via);
    return this.ownToken(authorization);
  }

  @Delete('current')
  @HttpCode(204)
  async revokeCurrent(
    @Actor() actor: string | null,
    @ActorVia() via: Via | null,
    @Headers('authorization') authorization?: string,
  ): Promise<void> {
    const login = tokenPerson(actor, via);
    await this.tokens.revoke(login, (await this.ownToken(authorization)).id);
  }

  @Delete(':id')
  @HttpCode(204)
  async revoke(@Actor() actor: string | null, @Param('id', input(tokenIdParam)) id: number): Promise<void> {
    await this.tokens.revoke(actor ?? '', id);
  }

  private async ownToken(authorization: string | undefined): Promise<CurrentTokenView> {
    const current = await this.tokens.currentOf(bearerOf(authorization) ?? '');
    if (!current) {
      throw new NotFoundException('this token is no longer valid');
    }
    return current;
  }
}
