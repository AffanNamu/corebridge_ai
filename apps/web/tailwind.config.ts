import type { Config } from 'tailwindcss';

// The same tokens as the app (apps/mobile/lib/core/theme/app_theme.dart), from the ARO AI mockups.
const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#090818',
        background: '#090818',
        surface: '#14122B',
        raised: '#1C1A3A',
        border: '#2E2B55',
        accent: { blue: '#5B7CFF', violet: '#A855F7', purple: '#8B5CF6', cyan: '#22D3EE' },
        success: '#22C55E',
        warning: '#F59E0B',
        'text-primary': '#F5F3FF',
        'text-secondary': '#B4B0D6',
        'text-muted': '#77739C',
      },
      backgroundImage: {
        brand: 'linear-gradient(135deg, #A855F7, #5B7CFF)',
        button: 'linear-gradient(90deg, #9D4EDD, #5B7CFF)',
        logo: 'linear-gradient(45deg, #EC4899, #A855F7, #5B7CFF, #22D3EE)',
      },
      borderRadius: { card: '18px' },
    },
  },
  plugins: [],
};

export default config;
