export const SCREEN_CAPTURE = Symbol('SCREEN_CAPTURE');

/** The interface sits with its implementation in `environment/screens/`, which the steps layer may import and the other way round it may not. */
export type {
  CapturePagesInput,
  CaptureResult,
  RenderDrawingInput,
  RenderMockupInput,
  ScreenCapture,
} from '../../../environment/screens/capture-types';
