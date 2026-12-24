import { vars } from './vars.css';

/**
 * A panel background that shows the custom theme's gradient when it has one: the gradient (under
 * a veil of the theme's own background, see themeBackdrop.ts) is fixed to the window, so the panels
 * read as one surface. Without a gradient it is the plain background colour.
 */
export const backdrop = (level: 'primary' | 'secondary') => ({
  backgroundColor: level === 'primary' ? vars.color.bgPrimary : vars.color.bgSecondary,
  backgroundImage: `var(--wz-backdrop-${level}, none)`,
  backgroundAttachment: 'fixed',
});
