import '@mui/material/styles';

declare module '@mui/material/styles' {
  /** The fills of the panels and rows that no standard palette token holds. */
  interface Surface {
    panel: string;
    selected: string;
    running: string;
  }
  interface Palette {
    surface: Surface;
  }
  interface PaletteOptions {
    surface?: Surface;
  }
}
