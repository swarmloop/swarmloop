import { Controller, Get } from '@nestjs/common';
import { Public } from '../../auth/guard/public.decorator';
import type { HealthView } from '../../contract/states/server-pause';
import { ContainerGate } from '../../sandbox/containers/container-gate';

@Public()
@Controller()
export class HealthController {
  constructor(private readonly gate: ContainerGate) {}

  @Get('health')
  health(): HealthView {
    return { status: 'ok', paused: this.gate.paused(), containers: this.gate.running() };
  }
}
