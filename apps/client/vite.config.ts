import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'

// https://vite.dev/config/
export default defineConfig({
  server: { proxy: {
    '/api': 'http://127.0.0.1:3210',
    '/socket.io': {target: 'http://127.0.0.1:3210', ws: true},
  } },
  optimizeDeps: { include: ['@fleet/core'] },
  build: {
    rolldownOptions: {
      input: [fileURLToPath(new URL('./index.html', import.meta.url)), fileURLToPath(new URL('./login.html', import.meta.url))],
    },
    commonjsOptions: { include: [/node_modules/, /packages[\\/]fleet/] },
  },
  plugins: [react()],
})
