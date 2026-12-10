import type { ReactElement } from 'react';
import type { OverviewFacts } from '@contract/api';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import { money } from '../../../../lib/format/format';
import { longDuration, oneIn } from '../format';
import { Placeholders } from '../sections/section-state';

function sentences(facts: OverviewFacts): string[] {
  const { firstTry, epicInTasks, priciestEpic } = facts;
  const lines = [
    `${firstTry.firstTry} of ${firstTry.merged} tasks merged on the first try` +
      (firstTry.allTimeOneIn === null ? '.' : `, against ${oneIn(firstTry.allTimeOneIn)} of all time.`),
  ];
  if (epicInTasks) {
    lines.push(
      `An epic costs about ${epicInTasks.ratio} tasks: ${money(epicInTasks.epicUsd)} against ${money(epicInTasks.taskUsd)}, ` +
        `and takes ${longDuration(epicInTasks.epicMs)} against ${longDuration(epicInTasks.taskMs)} (median times).`,
    );
  }
  if (priciestEpic) {
    lines.push(
      `The priciest epic of all time is ${priciestEpic.title} (${priciestEpic.key}): ${money(priciestEpic.usd)} ` +
        `for ${priciestEpic.tasks} tasks over ${priciestEpic.hours} hours, with ${priciestEpic.returns} returns.`,
    );
  }
  return lines;
}

/** Worth knowing: three facts the server works out, in sentences. */
export function WorthKnowing({ facts }: { facts: OverviewFacts | undefined }): ReactElement {
  return (
    <Box component="section" aria-label="Worth knowing" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
      <Typography variant="subtitle2" component="h2">
        Worth knowing
      </Typography>
      {facts === undefined ? (
        <Placeholders count={3} height={48} testId="worth-knowing-placeholder" grid={false} />
      ) : (
        sentences(facts).map((line) => (
          <Typography key={line} variant="body2">
            {line}
          </Typography>
        ))
      )}
    </Box>
  );
}
