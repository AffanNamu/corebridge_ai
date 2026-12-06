import type { Config } from 'tailwindcss';

// ARO AI design tokens. The values live in src/app/globals.css as CSS variables (from design/tokens.json), so every class
// follows the active theme (dark or light) with no rebuild and no reload.
const v = (name: string) => `rgb(var(--aro-${name}) / <alpha-value>)`;

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: v('canvas'),
        'canvas-alt': v('canvas-alt'),
        background: v('canvas'),
        surface: v('surface'),
        raised: v('surface-raised'),
        soft: v('surface-soft'),
        border: v('border'),
        accent: { DEFAULT: v('accent'), alt: v('accent-alt'), strong: v('accent-strong'), text: v('accent-text') },
        'on-accent': v('on-accent'),
        success: v('success'),
        warning: v('warning'),
        error: v('error'),
        'text-primary': v('text-primary'),
        'text-secondary': v('text-secondary'),
        'text-muted': v('text-muted'),
        cat: { 0: v('cat-0'), 1: v('cat-1'), 2: v('cat-2'), 3: v('cat-3'), 4: v('cat-4') },
      },
      backgroundImage: {
        brand: 'linear-gradient(135deg, rgb(var(--aro-accent)), rgb(var(--aro-accent-alt)))',
        button: 'linear-gradient(90deg, rgb(var(--aro-button-from)), rgb(var(--aro-button-to)))',
      },
      boxShadow: {
        glow: 'var(--aro-glow)',
        card: 'var(--aro-card-shadow)',
      },
      borderRadius: { card: '18px' },
    },
  },
  plugins: [],
};

export default config;
