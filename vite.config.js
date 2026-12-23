import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
export default defineConfig({
  root: 'extension',
  base: './',
  plugins: [react(), tailwind()],
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    target: 'chrome120',
    rollupOptions: {
      input: [
        'extension/index.html',
        'extension/player.html',
        'extension/call.html',
        'extension/companion.html',
      ],
    },
  },
})
