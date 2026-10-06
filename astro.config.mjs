// @ts-check
import { defineConfig, fontProviders } from 'astro/config';

import tailwindcss from '@tailwindcss/vite';

// https://astro.build/config
export default defineConfig({
	// Placeholder until the domain is registered — drives canonical URLs.
	site: 'https://ocopus.in',

	vite: {
		plugins: [tailwindcss()],
	},

	fonts: [
		{
			// Body + figures. A signage/newsprint grotesque whose tabular numerals
			// survive a column, which every bill and ledger on this site depends on.
			name: 'Archivo',
			cssVariable: '--font-archivo',
			provider: fontProviders.google(),
			weights: ['400 700'],
			styles: ['normal'],
			subsets: ['latin'],
			fallbacks: ['ui-sans-serif', 'system-ui', 'Segoe UI', 'sans-serif'],
		},
		{
			// Display. A soft geometric grotesk: rounded terminals and a generous
			// bowl, which is what keeps large headings friendly rather than stern.
			name: 'Manrope',
			cssVariable: '--font-manrope',
			provider: fontProviders.google(),
			weights: ['600 800'],
			styles: ['normal'],
			subsets: ['latin'],
			fallbacks: ['ui-sans-serif', 'system-ui', 'Segoe UI', 'sans-serif'],
		},
	],
});
