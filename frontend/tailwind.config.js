/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        muted: 'var(--text-muted)',
        canvas: 'var(--canvas)',
        surface: 'var(--surface)',
        primary: {
          50:  '#effcf8',
          100: '#d4f7ed',
          200: '#a8ecda',
          300: '#70d8c0',
          400: '#54c6ab',
          500: '#299d85',
          600: '#147d6f',
          700: '#11695e',
          800: '#185448',
          900: '#16473f',
          950: '#0c2924',
        },
        dark: {
          50:  '#f4f7f7',
          100: '#edf1f1',
          200: '#dce4e5',
          300: '#c1cdcf',
          400: '#a4b1b5',
          500: '#819196',
          600: '#56656b',
          700: '#384449',
          800: '#242d32',
          900: '#151b1e',
          950: '#0d1113',
        },
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        mono: ['JetBrains Mono', 'Fira Code', 'monospace'],
      },
    },
  },
  plugins: [],
}
