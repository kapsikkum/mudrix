import { createContext } from 'react';

/** The element beside the settings window that a page can draw into, where there is room for it */
export const SettingsAsideContext = createContext<HTMLElement | null>(null);

/** The window, a gap and a profile card next to each other */
export const SETTINGS_ASIDE_QUERY = '(min-width: 1101px)';
