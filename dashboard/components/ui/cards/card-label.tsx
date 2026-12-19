import type { ElementType, ReactElement, ReactNode } from 'react';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';

interface CardLabelProps {
  /** The element of the label: a heading where the card is a region, else a paragraph. */
  component?: ElementType;
  /** What sits at the right of the label, such as a 'see all' link. */
  aside?: ReactNode;
  /** How many the card holds, set in mono after the name. */
  count?: number;
  children: ReactNode;
}

/** The small uppercase name at the top of a card, with an optional slot at its right. */
export function CardLabel({ component = 'p', aside, count, children }: CardLabelProps): ReactElement {
  const label = (
    <Typography
      component={component}
      sx={{
        color: 'text.secondary',
        fontSize: '0.75rem',
        fontWeight: 400,
        letterSpacing: '0.08em',
        textTransform: 'uppercase',
      }}
    >
      {children}
      {count === undefined ? null : (
        <>
          {' '}
          <Box
            component="span"
            sx={{
              ml: 1,
              fontFamily: 'var(--font-mono)',
              fontSize: '0.875rem',
              color: 'text.primary',
              letterSpacing: 0,
            }}
          >
            {count}
          </Box>
        </>
      )}
    </Typography>
  );
  if (aside === undefined) {
    return label;
  }
  return (
    <Box sx={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', columnGap: 1 }}>
      {label}
      <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'flex-end', columnGap: 1 }}>
        {aside}
      </Box>
    </Box>
  );
}
