import { test as base } from '@playwright/test';
import {
  rendererFixtures,
  type RendererTestFixtures,
  type RendererWorkerFixtures,
} from './renderer-fixtures.spec-helpers';

export const test = base.extend<RendererTestFixtures, RendererWorkerFixtures>(rendererFixtures);
