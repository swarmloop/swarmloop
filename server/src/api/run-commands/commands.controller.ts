import { Controller, Get, NotFoundException, Param } from '@nestjs/common';
import Joi from 'joi';
import { Actor } from '../../auth/guard/actor.decorator';
import type { CommandView } from '../../contract/commands/command';
import { input } from '../../core/input/pipe';
import { CommandService } from '../../pipeline/commands/command.service';

@Controller('commands')
export class CommandsController {
  constructor(private readonly commands: CommandService) {}

  @Get(':id')
  async view(@Actor() actor: string | null, @Param('id', input(Joi.string().min(1))) id: string): Promise<CommandView> {
    const view = await this.commands.view(id, actor);
    if (!view) throw new NotFoundException('the command is missing');
    return view;
  }
}
