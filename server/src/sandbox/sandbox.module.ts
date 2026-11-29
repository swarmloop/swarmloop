import { Module } from '@nestjs/common';
import { ContainerGate } from './containers/container-gate';
import { RunningWork } from './containers/running-work';
import { SandboxService } from './sandbox.service';

@Module({
  providers: [ContainerGate, RunningWork, SandboxService],
  exports: [ContainerGate, RunningWork, SandboxService],
})
export class SandboxModule {}
