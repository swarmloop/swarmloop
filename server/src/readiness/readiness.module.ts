import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { HistoryModule } from '../history/history.module';
import { ProvidersModule } from '../integrations/providers.module';
import { LiveModule } from '../live/live.module';
import { PipelineModule } from '../pipeline/pipeline.module';
import { SandboxModule } from '../sandbox/sandbox.module';
import { ReadinessModelCredential } from './model-credential';
import { ReadinessPaths } from './paths';
import { ReadinessBacklogPass } from './backlog-pass';
import { ReadinessStalls } from './stalls';
import { ReadinessService } from './readiness.service';

@Module({
  imports: [SandboxModule, PipelineModule, ProvidersModule, AuthModule, HistoryModule, LiveModule],
  providers: [ReadinessService, ReadinessModelCredential, ReadinessPaths, ReadinessStalls, ReadinessBacklogPass],
  exports: [ReadinessService],
})
export class ReadinessModule {}
