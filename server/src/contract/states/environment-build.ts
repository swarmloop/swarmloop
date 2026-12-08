/** The kind of the document a run keeps when its repository's environment does not build on its base. */
export const ENVIRONMENT_BUILD = 'environment_build';

/** What that document holds: which environment file broke the build, the content that names it and the build's output. */
export interface EnvironmentBuildFailure {
  repository: string;
  /** The Dockerfile that did not build. */
  file: string;
  /** The content id of the Dockerfile and its context: the same content fails the same way. */
  content: string;
  /** What the build said. */
  output: string;
}
