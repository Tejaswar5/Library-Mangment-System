import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const target = env.API_PROXY_TARGET || 'http://127.0.0.1:8000'

  return {
    plugins: [react()],
    server: {
      proxy: {
        '/api': target,
        '/auth': target,
        '/attendance': target,
        '/students': target,
        '/books': target,
      },
    },
    test: {
      include: ['src/**/*.test.js', 'src/**/*.test.jsx'],
      environment: 'jsdom',
      setupFiles: ['./src/testSetup.js'],
      clearMocks: true,
      restoreMocks: true,
    },
  }
})
