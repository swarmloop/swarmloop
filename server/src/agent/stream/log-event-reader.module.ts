import { Global, Module } from '@nestjs/common';
import { LOG_EVENT_READER } from '../../history/upgrade/output-import';
import { logEventOfAnyRuntime } from '../../integrations/agent-runtime/agent-runtime.registry';

/** Gives the old-file import the reader of every runtime, as the live module is seen by every module. */
@Global()
@Module({
  providers: [{ provide: LOG_EVENT_READER, useValue: logEventOfAnyRuntime }],
  exports: [LOG_EVENT_READER],
})
export class LogEventReaderModule {}
