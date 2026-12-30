# swarmloop design rules

These rules record the dashboard as it is.
Values come from `dashboard/lib/appearance/theme.ts` and the screens on main (the Overview at `/`).
A value is never changed here: the theme file is the source, and changing a value is a decision of the person who owns the product.

## Fonts

- IBM Plex Sans, weights 400, 500 and 600, as `--font-sans`.
  It is the theme's font family, with `"Segoe UI", sans-serif` as the fallback.
- IBM Plex Mono, weights 400 and 500, as `--font-mono`.
- Both are loaded from files in the repository (`dashboard/app/layout.tsx`), so a build needs no network.
- The `h5` heading uses weight 560 and letter spacing -0.03em; other headings keep MUI's defaults.
  Buttons are not upper-cased and use weight 560.
- Body text on the Overview is 0.875 rem.

## Colors

Colors are theme tokens (`primary.main`, `divider`, …) or the chart variables below, never a hex value in a component.

| Token                 | Light     | Dark      |
| --------------------- | --------- | --------- |
| primary               | `#1f6b4a` | `#6fbf96` |
| primary contrast text | `#f7f4ee` | `#1c1915` |
| secondary             | `#8a5a2a` | `#d7a36a` |
| background default    | `#f3f0e8` | `#1c1915` |
| background paper      | `#faf8f4` | `#26221c` |
| text primary          | `#1c1915` | `#f7f4ee` |
| text secondary        | `#5e584e` | `#c4bbae` |
| divider               | `#e3dcd0` | `#3d362c` |
| error                 | `#9c3b2e` | `#e39a90` |
| warning               | `#a15c12` | `#e8a15a` |
| success               | `#1f6b4a` | `#6fbf96` |
| info                  | `#2f5d73` | `#86b7c9` |
| surface.panel         | `#efebe3` | `#221e19` |
| surface.selected      | `#e7e1d5` | `#2f2a23` |
| surface.running       | `#f6f3ed` | `#2a251f` |

Chart colors, checked for colour-blind separation and contrast against each mode's paper:

| Variable               | Light     | Dark      |
| ---------------------- | --------- | --------- |
| `--chart-done`         | `#2f8a57` | `#3a9e66` |
| `--chart-active`       | `#3a74b8` | `#5b95e0` |
| `--chart-failed`       | `#c2453a` | `#e3685b` |
| `--chart-money`        | `#b5651d` | `#bd7f37` |
| `--chart-returns`      | `#2f5d73` | `#86b7c9` |
| `--chart-grid`         | `#ebe5da` | `#353028` |
| `--chart-axis`         | `#8a847a` | `#8f877a` |
| `--swarmloop-skipped`  | `#8a847a` | `#c4bbae` |

### The run page's robot strip

The strip's drawing takes these variables, the same in both schemes unless a row says otherwise.

| Variable            | Light     | Dark      |
| ------------------- | --------- | --------- |
| `--robot-shade`     | `#36896a` | `#36896a` |
| `--robot-body`      | `#62c39a` | `#62c39a` |
| `--robot-shine`     | `#8fe0bd` | `#8fe0bd` |
| `--robot-screen`    | `#15231f` | `#15231f` |
| `--robot-cream`     | `#fff6e6` | `#fff6e6` |
| `--robot-gold`      | `#ffc15e` | `#ffc15e` |
| `--robot-coral`     | `#ff7d6b` | `#ff7d6b` |
| `--robot-sky`       | `#8db8ff` | `#8db8ff` |
| `--robot-wood`      | `#d7a36a` | `#d7a36a` |
| `--robot-wood-dark` | `#8a5a2a` | `#8a5a2a` |
| `--robot-sand`      | `#b9ab95` | `#b9ab95` |
| `--robot-amber`     | `#e8a15a` | `#e8a15a` |
| `--robot-iron`      | `#4a4236` | `#4a4236` |
| `--robot-stone`     | `#8a847a` | `#8a847a` |
| `--robot-white`     | `#fff`    | `#fff`    |
| `--robot-lamp`      | `#3a9e66` | `#3a9e66` |
| `--robot-stamp`     | `#2f8a57` | `#2f8a57` |
| `--robot-bug-dark`  | `#2b1a30` | `#2b1a30` |
| `--robot-bug`       | `#8a4f7d` | `#8a4f7d` |
| `--robot-paper`     | `#fffdf8` | `#f7f4ee` |
| `--robot-floor`     | `#cfc6b6` | `#4a4236` |

A colour of the run page's robot strip tells no state.

### One meaning per color

- Money is secondary (`--chart-money` in a chart).
- Running and preparing are the active blue, `--chart-active`: the word, the icon and the chart of running work use it.
- Merged and done are success (`--chart-done` in a chart).
- Errors and failed are error (`--chart-failed` in a chart).
- Code review is `--chart-active` (blue); checks are info.
  A run that waits for a person is warning; a returned run is `--chart-returns`, which is the info colour; a skipped step is `--swarmloop-skipped`.
  No purple is used, except the one exception: the bug's purple of the robot strip (`--robot-bug`, with `--robot-bug-dark`).
- The run board's return lines are `text.secondary`, a neutral standard color the product owner chose, one equal 16 px gap apart in height and width; a returned run keeps `--chart-returns` (now the info colour).
- A color never carries a second meaning, and a state is never told by color alone: its words are next to it.

## Spacing and shape

- Spacing is MUI's default 8 px unit: `1` is 8 px, `0.5` is 4 px, `2` is 16 px.
  Gaps and padding use the spacing scale, never a raw pixel value.
- A field with a label on its border stands at least `2` (16 px) below what is above it.
- The radius is 10 px (the theme's `shape.borderRadius`).
- Below the `md` breakpoint a touch target (button, icon button, tab, toggle, list and menu item) is at least 40 px tall.
- The theme turns off the accordion expand icon's rotation under `prefers-reduced-motion`; any motion a new screen adds does the same.

## Cards

A card is a paper surface with elevation 0, a 1 px border in the divider color and the theme radius.
No shadow and no other border value: the theme holds none, and a card takes the 1 px border from the screens' own `border: 1` with `borderColor: 'divider'`.

## Figures and words

- Figures (counts, money, durations, ids) are set in the mono font, so columns of them line up.
- A figure never stands alone: a number in a tile always has words that say what it counts and over which period.
- A chart is preceded by one sentence that says what it shows and what to read from it.
- An empty state says what is empty and what to do next, in plain words: "Nothing running" and "No runs yet.
  + New, at the top of the runs panel, starts one." are the Overview's own.
  A blank area is never an empty state.
- Text is plain words for a person: no raw JSON, no internal ids or class names.

## Links

One link style, from the theme: the primary color, no underline until hover, a 2 px primary outline on keyboard focus.

## Shared components

- A part drawn in more than one place is one component in `dashboard/components/ui`.
  Pages and features compose those components, never a copy or a look-alike.
- These parts are such components: the header, the milestone heading and progress, the left panel and its row, the task row, the Runs table's run row, the figure card, the status icon and the progress bar.
- `Segments` is the one progress bar and ring.
- The header has no fill of its own.
- The left panel is `surface.panel`, its selected row `surface.selected` and a running task row `surface.running`.

## Checking a layout

- Every layout is checked at 1440 px wide (1440 × 900) and at phone width (390 × 844) before it is handed over.
- At 1440 px short content fills the viewport and nothing is clipped; at phone width the page grows and scrolls down, and nothing overlaps or is cut.
- Both are checked in the light and the dark scheme.
- `.swarmloop.json` names the Overview's capture at both sizes; a run renders only the pages its brief asks to check, and `.swarmloop.json` also names Runs, Backlogs, a run and Settings at both sizes, and a change to a screen is judged by looking at that picture.
