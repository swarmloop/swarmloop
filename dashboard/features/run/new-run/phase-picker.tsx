'use client';

import type { Dispatch, ReactElement, SetStateAction } from 'react';
import Checkbox from '@mui/material/Checkbox';
import FormControlLabel from '@mui/material/FormControlLabel';
import FormGroup from '@mui/material/FormGroup';
import type { PhaseName } from '@contract/steps/steps';
import { PHASES } from '@contract/steps/steps';
import { phaseLabel } from '../../../lib/format/phase-label';
import { usePhone } from '../../../lib/appearance/use-phone';

export function PhasePicker({
  picked,
  frozen,
  setPicked,
}: {
  picked: PhaseName[];
  frozen: PhaseName[];
  setPicked: Dispatch<SetStateAction<PhaseName[]>>;
}): ReactElement {
  const phone = usePhone();
  return (
    <FormGroup
      sx={{
        display: 'grid',
        gridTemplateColumns: phone ? 'repeat(2, minmax(0, 1fr))' : 'repeat(4, max-content)',
        columnGap: 2,
        rowGap: 0.5,
      }}
    >
      {PHASES.map((phase) => (
        <FormControlLabel
          key={phase}
          sx={{ mr: 0 }}
          label={phaseLabel(phase)}
          control={
            <Checkbox
              size="small"
              checked={phase === 'planning' || picked.includes(phase)}
              disabled={frozen.includes(phase)}
              onChange={(event) => {
                setPicked((current) =>
                  event.target.checked
                    ? PHASES.filter((item) => item === phase || current.includes(item))
                    : current.filter((item) => item !== phase),
                );
              }}
            />
          }
        />
      ))}
    </FormGroup>
  );
}
