import { readFileSync } from 'fs';
import { readdir } from 'fs/promises';
import { join } from 'path';
import type { AppConfig } from '../../config/env/env';
import { fileRoute, type RunImageView } from '../../contract/documents/run-files';
import { imagesDir } from '../../history/files/run-paths';
import type { SandboxMount } from '../../core/files/sandbox-mount';
import type { ImplementationResult } from '../../agent-result/definitions/implementation/implementation';
import type { ResultDefinition } from '../../agent-result/result-definition';
import { resultPromptFor } from '../../agent-result/result-prompt';
import type { EnvironmentConfig } from '../../environment/image/manifest-types';
import { fromSwarmloop, readEnvironmentConfig, SWARMLOOP_FILE } from '../../environment/project/config';
import { withEnvironment } from '../../environment/project/note';
import type { ModelStepContext } from '../agent-step';
import { withAddedRepos } from '../follow-up';
import { touchedPages } from '../shared/screens/touched-pages';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import type { openWorkplace } from './state/workplace';

/** The renders an agent may ask for in one visit; a request over it is refused in words. */
export const RENDER_REQUESTS_PER_VISIT = 3;

const IMAGES_MOUNT = '/work/brief/images';

/** The screens of the project the plan touches: what the agent may ask to render, and the images it may open. */
export interface RenderOffer {
  /** Host path of the worktree the pages are served from. */
  tree: string;
  environment: EnvironmentConfig;
  /** The names of the pages the plan touches. */
  pages: string[];
  /** The reference images of the run, as paths in the agent's sandbox. */
  references: string[];
}

/** The reference images and mockups already in the run's images folder, as paths under /work/brief/images. */
export async function referenceImages(config: AppConfig, key: string): Promise<string[]> {
  const folder = imagesDir(config, key);
  const names = await readdir(folder, { recursive: true }).catch(() => [] as string[]);
  return names
    .filter((name) => /(^|\/)(reference|mockup)-[^/]+\.png$/.test(name))
    .sort()
    .map((name) => join(IMAGES_MOUNT, name));
}

/** True when the manifest in the worktree names screens, so a project without them costs no git read. */
function namesScreens(mount: SandboxMount): boolean {
  try {
    return fromSwarmloop(readFileSync(join(mount.hostPath, SWARMLOOP_FILE), 'utf8')).screens !== undefined;
  } catch {
    return false;
  }
}

/** The offer of a visit: set when the project names screens and a file of the plan is in one of their pages. */
export async function renderOffer(
  mounts: SandboxMount[],
  files: string[],
  references: () => Promise<string[]>,
): Promise<RenderOffer | null> {
  for (const mount of mounts.filter(namesScreens)) {
    const environment = await readEnvironmentConfig(mount.hostPath);
    const pages = touchedPages(environment?.screens, files).map((page) => page.name);
    if (environment && pages.length > 0) {
      return { tree: mount.hostPath, environment, pages, references: await references() };
    }
  }
  return null;
}

/** The sandbox path of a captured image. */
function sandboxPath(key: string, image: RunImageView): string {
  return join(IMAGES_MOUNT, decodeURIComponent(image.path.slice(fileRoute(key, 'images', '').length)));
}

/** The message that continues the agent's chat after a request: the images to open, or why there are none. */
async function messageFor(
  capture: ScreenCapture,
  offer: RenderOffer,
  key: string,
  asked: string[],
  request: number,
): Promise<string> {
  if (request > RENDER_REQUESTS_PER_VISIT) {
    return `No more renders are made in this visit: ${RENDER_REQUESTS_PER_VISIT} were made. Correct what you saw and send the final result without \`render\`.`;
  }
  const known = new Set(offer.environment.screens?.pages.map((page) => page.name));
  const pages = asked.filter((name) => known.has(name));
  const unknown = asked.filter((name) => !known.has(name));
  const lines = unknown.length
    ? [`There is no page named ${unknown.join(', ')}. The pages are: ${[...known].join(', ')}.`]
    : [];
  if (pages.length === 0) {
    return lines.join('\n');
  }
  const { tree, environment } = offer;
  const done = await capture.capturePages({ key, step: 'implement', round: String(request), tree, environment, pages });
  if (!done.ok) {
    return [...lines, 'The render failed. Its log:', done.log].join('\n');
  }
  return [
    ...lines,
    'The pages are rendered. Open these images, compare them with the references and correct the look:',
    ...done.images.map((image) => `- ${sandboxPath(key, image)} (${image.screen}, ${image.width}x${image.height})`),
  ].join('\n');
}

/**
 * Answers the render requests of the agent's result in its own chat, up to RENDER_REQUESTS_PER_VISIT, and returns
 * the last result. Every follow-up is a launch, which mounts the images folder again, so the new PNGs are there to open.
 * An unreachable renderer is not caught: it reaches the wait of the container layer.
 */
export async function answerRenders(
  deps: { capture: ScreenCapture; offer: RenderOffer | null },
  ctx: ModelStepContext,
  key: string,
  prompt: { ask: { definition: ResultDefinition }; full: string; added: string | null },
  first: {
    workplace: Awaited<ReturnType<typeof openWorkplace>>;
    asked: (value: unknown) => string[];
    value: ImplementationResult;
  },
): Promise<ImplementationResult> {
  let { value } = first;
  const { offer } = deps;
  const { workplace } = first;
  const definition: ResultDefinition = prompt.ask.definition;
  for (let request = 1; offer && value.render?.length && request <= RENDER_REQUESTS_PER_VISIT + 1; request++) {
    const message = `${await messageFor(deps.capture, offer, key, value.render, request)}\n\n${resultPromptFor(definition, definition.name)}`;
    const again = await ctx.launch({
      ...workplace.sameWorkplace,
      prompt: withEnvironment(message, workplace.executionRules),
      freshPrompt: withEnvironment(
        `${withAddedRepos(prompt.full, prompt.added)}\n\n${message}`,
        workplace.executionRules,
      ),
      result: definition,
      check: first.asked,
    });
    const next = again.resultValue as ImplementationResult;
    // A corrected checklist stays in force until a later result corrects it again.
    value = { ...next, plan: next.plan?.length ? next.plan : value.plan };
  }
  return value;
}
