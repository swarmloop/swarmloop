/** The one card of the Overview: a paper surface with a divider border and the theme radius, no shadow. */
export const cardSx = {
  bgcolor: 'background.paper',
  border: 1,
  borderColor: 'divider',
  borderRadius: 1,
  p: 3,
  minWidth: 0,
} as const;

/** The small uppercase name at the top of a card. */
export const overlineSx = {
  color: 'text.secondary',
  fontSize: '0.75rem',
  fontWeight: 400,
  letterSpacing: '0.08em',
  textTransform: 'uppercase',
} as const;
