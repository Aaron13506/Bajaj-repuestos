import type { Config } from 'tailwindcss'

const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx}',
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-inter)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        display: ['var(--font-poppins)', 'var(--font-inter)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      colors: {
        // Neutros calibrados a la identidad oficial de Motokira:
        // #F4F4F0 (hueso cálido) en 50 y #111315 (obsidiana) en 900.
        gray: {
          50: '#F4F4F0',
          100: '#EAEAE4',
          200: '#DCDCD4',
          300: '#C7C7BE',
          400: '#999A94',
          500: '#686A66',
          600: '#4F5255',
          700: '#36393D',
          800: '#1D2024',
          900: '#111315',
          950: '#090A0B',
        },
        // Escala de acento de marca centrada en el carmesí oficial (#E11D48).
        brand: {
          50: '#FFF1F2',
          100: '#FFE4E6',
          200: '#FECDD3',
          300: '#FDA4AF',
          400: '#FB7185',
          500: '#F43F5E',
          600: '#E11D48',
          700: '#BE123C',
          800: '#9F1239',
          900: '#881337',
          950: '#4C0519',
          ink: '#111315',
          paper: '#F4F4F0',
        },
      },
    },
  },
  plugins: [],
}
export default config
