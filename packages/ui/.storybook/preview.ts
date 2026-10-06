import type { Preview } from '@storybook/svelte-vite';
import '../src/storybook.css';

/**
 * Every story is checked by axe (addon-a11y): violations fail the a11y panel
 * and `test-storybook`. The toolbar switches light/dark through the `.dark`
 * class, exactly as the app does.
 */
const preview: Preview = {
  parameters: {
    a11y: { test: 'error' },
    layout: 'padded',
    controls: { expanded: true },
  },
  globalTypes: {
    theme: {
      description: 'Colour theme',
      toolbar: {
        title: 'Theme',
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Light' },
          { value: 'dark', title: 'Dark' },
        ],
        dynamicTitle: true,
      },
    },
  },
  initialGlobals: { theme: 'light' },
  decorators: [
    (story, context) => {
      document.documentElement.classList.toggle('dark', context.globals.theme === 'dark');
      return story();
    },
  ],
};

export default preview;
