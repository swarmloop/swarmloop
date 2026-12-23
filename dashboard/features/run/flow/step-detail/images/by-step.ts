import type { AttachmentRef } from '@contract/documents/attachments';
import type { RunFilesView, RunImageKind, RunImageView } from '@contract/documents/run-files';
import { isShownImage } from '../../../../../components/images/file-url';
import type { ShownImage } from '../../../../../components/images/image-viewer';

/** The pictures of one kind from one round of a step, under a heading in plain words. */
interface ImageGroup {
  heading: string;
  images: ShownImage[];
}

/** What a step shows of the run's files: its picture groups and the files that are only downloads. */
interface StepFiles {
  groups: ImageGroup[];
  downloads: AttachmentRef[];
}

/** The first step of a run: the reference images and the attachments of the task show there. */
const FIRST_STEP = 'research';
const KIND_WORDS: Record<RunImageKind, string> = {
  reference: 'Mockups on file',
  mockup: 'Mockups drawn',
  drawing: 'Pictures drawn',
  screenshot: 'Screenshots',
};
const KIND_ORDER: RunImageKind[] = ['drawing', 'mockup', 'reference', 'screenshot'];

/** `home-page` is `Home page`. */
function screenWords(screen: string): string {
  const words = screen.replaceAll('-', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A page by its name, size and colour scheme; a picture that was sent with the task is named by its file, whatever its size. */
function imageWords(image: RunImageView): string {
  return image.step === 'start'
    ? image.screen
    : `${screenWords(image.screen)}, ${image.width} by ${image.height}, ${image.scheme}`;
}

function groupsOf(images: readonly RunImageView[], heading: (image: RunImageView) => string): ImageGroup[] {
  const groups = new Map<string, ImageGroup>();
  for (const image of images) {
    const words = heading(image);
    const group = groups.get(words) ?? { heading: words, images: [] };
    group.images.push({ path: image.path, label: imageWords(image) });
    groups.set(words, group);
  }
  return [...groups.values()];
}

const byRoundThenKind = (a: RunImageView, b: RunImageView): number =>
  Number(a.round) - Number(b.round) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);

/**
 * The run's files as one step shows them: the first step has the reference images and the attachments, the plan its
 * drawings and mockups, and implement and checks their screenshots, each round apart. Any other step has none.
 */
export function stepFiles(files: RunFilesView, step: string): StepFiles {
  if (step === FIRST_STEP) {
    return {
      groups: groupsOf(
        files.images.filter((image) => image.step === 'start' && isShownImage(image.screen)),
        () => 'Reference images',
      ),
      downloads: files.attachments.filter((file) => file.path !== undefined && !isShownImage(file.name)),
    };
  }
  const own = files.images.filter((image) => image.step === step).sort(byRoundThenKind);
  return {
    groups: groupsOf(own, (image) => `${KIND_WORDS[image.kind]}, round ${image.round}`),
    downloads: [],
  };
}
