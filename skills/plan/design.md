# Drawing a page

This is the method for the drawings of the plan step: each page the prompt lists, and each state the task builds of it.
A drawing is one HTML file in the `html` of an entry of `drawings`, and the renderer shows it as a picture.
The drawing is never a file of the repository, so write it only into your result.

## Start from the page as it is now

The prompt gives the page as it is now, in each size and scheme, as paths of pictures.
Open each one with the read tool and draw from it: keep every element, text and spacing the brief does not name, and change only what the brief asks.
A page the repository does not have yet has no such picture; draw it from the brief and the design rules alone, and keep its parts in line with the pages around it.

## Real size and real data

Draw the page with the data it shows in use, not with a placeholder: the most entries each list on the page shows, the longest texts the brief names, the counts and the states the brief gives.
The run that builds the page gives its fixture the same data, because the plan lists the fixture files in the items that build the page.
When the brief does not name that data, ask your planner through `questions` before you draw.

## The project's look

Use the fonts of the project, the colours, sizes and spacing its design rules file names, and the markup and classes of its shared components.
Draw a shared component as the page uses it; do not restyle it or draw a copy of it.
Draw each page in each of the project's colour schemes, so the scheme you draw is the one its render shows.

## States

A state is a part of the page the user opens or triggers: an open tab, a list, a menu, a dialog, a drawer, a hover.
Draw each state the task builds as its own entry with its `state` name, at the same sizes and in the same schemes as the page.
The entry without a state is the page as it opens.
A state drawing shows the page with that state in place: the tab selected, the list expanded, the menu or dialog or drawer open, the hovered element in its hover look.

## A canvas or WebGL scene

Draw the scene with the library the app will use, the one in the project's dependencies, at the composition, camera and materials the brief describes.
Build the scene in the drawing's own page, with no network request: the renderer loads only the project's own pages and the drawings of the run.
Mark the element that holds the scene `aria-busy="true"` before the scene starts, and clear the attribute once its first frame is drawn.
The renderer waits for the attribute to clear; a scene still marked busy after the limit fails its render, and the render log says so.

## Check your renders

The renders come back in your next message with their paths.
Look at each one against the brief and the design rules, and redraw what does not follow them.
When all of them follow the brief and the design rules, send the final result without `drawings`.
