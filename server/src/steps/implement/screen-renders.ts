import { briefFolderPath } from '../../core/files/brief-folders';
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
import { withEnvironment } from '../../environment/project/note';
import type { ModelStepContext } from '../agent-step';
import { withAddedRepos } from '../follow-up';
import { repositoryScreens } from '../../environment/screens/repository-screens';
import { checkedPages } from '../shared/screens/checked-pages';
import type { PairedLook } from '../shared/screens/look-pairs';
import type { ScreenCapture } from '../shared/screens/screen-capture';
import { renderRounds } from '../shared/screens/render-rounds';
import type { openWorkplace } from './state/workplace';

const IMAGES_MOUNT = briefFolderPath('images');

/** The pages of the project the brief asked to check: what the agent may ask to render, and the images it may open. */
export interface RenderOffer {
  /** Host path of the worktree the pages are served from. */
  tree: string;
  environment: EnvironmentConfig;
  /** The names of the pages the brief asked to check. */
  pages: string[];
  /** The reference images of the run, as paths in the agent's sandbox. */
  references: string[];
  /** The pages whose look is judged in this run: against the render of their own mockup, or against the approved picture. */
  looks: PairedLook[];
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

/** The offer of a visit: set when the project names screens and the brief asked to check one of their pages. */
export async function renderOffer(
  mounts: SandboxMount[],
  names: string[],
  references: () => Promise<string[]>,
  looks: () => Promise<PairedLook[]>,
): Promise<RenderOffer | null> {
  for (const mount of mounts) {
    const environment = (await repositoryScreens(mount.hostPath))?.environment;
    const pages = checkedPages(environment?.screens, names).map((page) => page.name);
    if (environment && pages.length > 0) {
      return { tree: mount.hostPath, environment, pages, references: await references(), looks: await looks() };
    }
  }
  return null;
}

/** The sandbox path of a captured image. */
function sandboxPath(key: string, image: RunImageView): string {
  return join(IMAGES_MOUNT, decodeURIComponent(image.path.slice(fileRoute(key, 'images', '').length)));
}

/** The line of a rendered image: its page, size and scheme, and for a judged page the approved picture of that size and scheme to compare it with. A state picture is never named: the page as it opens is what the image shows. */
function imageLine(key: string, offer: RenderOffer, image: RunImageView): string {
  const look = offer.looks.find((item) => item.page === image.screen);
  const matching =
    look?.renders.filter(
      (render) =>
        render.state === undefined &&
        render.width === image.width &&
        render.height === image.height &&
        render.scheme === image.scheme,
    ) ?? [];
  const against =
    matching.length > 0
      ? `; compare with the ${look?.pictures ? 'approved picture' : 'mockup render'} ${matching.map((render) => render.path).join(', ')}`
      : '';
  return `- ${sandboxPath(key, image)} (${image.screen}, ${image.width}x${image.height}, ${image.scheme}${against})`;
}

/** The message that continues the agent's chat after a request: the images to open, or why there are none. */
async function messageFor(
  capture: ScreenCapture,
  offer: RenderOffer,
  key: string,
  asked: string[],
  request: number,
): Promise<string> {
  const pages = asked.filter((name) => offer.pages.includes(name));
  const unknown = asked.filter((name) => !offer.pages.includes(name));
  const lines = unknown.length
    ? [`There is no page named ${unknown.join(', ')} in this run. The pages are: ${offer.pages.join(', ')}.`]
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
    ...done.images.map((image) => imageLine(key, offer, image)),
  ].join('\n');
}

/**
 * Answers the render requests of the agent's result in its own chat and returns the last result. The rounds and their
 * limit are renderRounds'; this keeps the offer, the message for each request and the launch of each follow-up.
 * Every follow-up is a launch, which mounts the images folder again, so the new PNGs are there to open.
 * An unreachable renderer is not caught: it reaches the wait of the container layer.
 */
export async function answerRenders(
  deps: { capture: ScreenCapture; offer: RenderOffer | null },
  ctx: ModelStepContext,
  key: string,
  prompt: { ask: { definition: ResultDefinition }; full: string; added: string | null },
  first: {
    workplace: Awaited<ReturnType<typeof openWorkplace>>;
    asked: (value: unknown) => Promise<string[]>;
    value: ImplementationResult;
  },
): Promise<ImplementationResult> {
  const { offer } = deps;
  if (!offer) {
    return first.value;
  }
  const { workplace } = first;
  const definition: ResultDefinition = prompt.ask.definition;
  let current = first.value;
  return renderRounds({
    value: first.value,
    wants: (value) => Boolean(value.render?.length),
    message: (value, request) => messageFor(deps.capture, offer, key, value.render ?? [], request),
    again: async (text) => {
      const message = `${text}\n\n${resultPromptFor(definition, definition.name)}`;
      const launched = await ctx.launch({
        ...workplace.sameWorkplace,
        prompt: withEnvironment(message, workplace.executionRules),
        freshPrompt: withEnvironment(
          `${withAddedRepos(prompt.full, prompt.added)}\n\n${message}`,
          workplace.executionRules,
        ),
        result: definition,
        check: first.asked,
      });
      const next = launched.resultValue as ImplementationResult;
      // A corrected checklist stays in force until a later result corrects it again.
      current = { ...next, plan: next.plan?.length ? next.plan : current.plan };
      return current;
    },
  });
}
