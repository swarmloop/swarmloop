import { Body, Controller, Get, Put } from '@nestjs/common';
import { input } from '../../core/input/pipe';
import { Actor } from '../../auth/guard/actor.decorator';
import { requirePerson } from '../../auth/connections/connection-catalog';
import type { SettingsBody } from '../../contract/api';
import type { SettingsView } from '../../contract/views/settings';
import { retentionBody, settingsBody } from './settings-input';
import { SettingsService } from './settings.service';

@Controller('settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  read(@Actor() actor: string | null): Promise<SettingsView> {
    return this.settings.view(actor);
  }

  @Put('retention')
  saveRetention(
    @Actor() actor: string | null,
    @Body(input(retentionBody)) body: { days: 3 | 7 | 30 | null },
  ): Promise<SettingsView> {
    return this.settings.saveRetention(actor, body);
  }

  @Put()
  save(@Actor() actor: string | null, @Body(input(settingsBody)) body: SettingsBody): Promise<SettingsView> {
    return this.settings.save(requirePerson(actor), body);
  }
}
