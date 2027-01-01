/** The top offset the shell's header, side panel and page start below: the star strip's height while it shows, else none. */
export const TOP_STRIP_OFFSET = 'var(--swarmloop-top-strip, 0px)';

/** The strip's line height in px, without its bottom border. */
export const TOP_STRIP_HEIGHT = 40;

/** The strip's bottom border in px. */
export const TOP_STRIP_BORDER = 1;

/** The strip's height with its border, set on the root while the strip renders, so the shell starts below it. */
export const TOP_STRIP_STYLES = {
  ':root': { '--swarmloop-top-strip': `${TOP_STRIP_HEIGHT + TOP_STRIP_BORDER}px` },
};
