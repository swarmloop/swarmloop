import { Body, Controller, Get, Put } from '@nestjs/common';
import { Actor } from '../../auth/guard/actor.decorator';
import { requirePerson } from '../../auth/connections/connection-catalog';
import type { SettingsView } from '../../contract/views/settings';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  read(@Actor() actor: string | null): Promise<SettingsView> {
    return this.settings.view(actor);
  }

  @Put('retention')
  saveRetention(@Actor() actor: string | null, @Body() body: unknown): Promise<SettingsView> {
    return this.settings.saveRetention(actor, body);
  }

  @Put()
  save(@Actor() actor: string | null, @Body() body: unknown): Promise<SettingsView> {
    return this.settings.save(requirePerson(actor), body);
  }
}
