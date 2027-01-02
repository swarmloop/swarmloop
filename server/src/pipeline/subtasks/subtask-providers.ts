import { SubtaskOps } from '../../steps/shared/subtasks/subtask-ops';
import { SubtaskMergeRecord } from './merge-record';
import { SubtaskPort } from './port';

/** The providers of the subtask port: the port itself and the abstract class the steps ask for. */
export const subtaskProviders = [SubtaskMergeRecord, SubtaskPort, { provide: SubtaskOps, useExisting: SubtaskPort }];

/** What PipelineModule exports of the subtask port. */
export const subtaskExports = [SubtaskPort];
