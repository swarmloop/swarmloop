import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import Box from '@mui/material/Box';
import { RowFigures } from './row-figures';

interface SubtaskRowProps {
  title: string;
  href: string;
  icon: ReactNode;
  money?: string;
}

/** One indented subtask line of an epic: its state icon, its title as the link to its run and its money. */
export function SubtaskRow({ title, href, icon, money }: SubtaskRowProps): ReactElement {
  return (
    <Box component="li" sx={{ listStyle: 'none', display: 'flex', alignItems: 'center', gap: 1, minWidth: 0, py: 0.5 }}>
      {icon}
      <Box
        component={Link}
        href={{ pathname: href }}
        sx={{ color: 'inherit', fontSize: 14, textDecoration: 'none', overflowWrap: 'anywhere', minWidth: 0 }}
      >
        {title}
      </Box>
      <Box sx={{ ml: 'auto', display: 'flex' }}>
        <RowFigures money={money} />
      </Box>
    </Box>
  );
}
