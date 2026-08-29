import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@shared': resolve(__dirname, 'src/shared'),
      '@main': resolve(__dirname, 'src/main'),
      '@worldhub-kit': resolve(__dirname, 'vendor/worldhub-kit')
    }
  },
  test: {
    include: ['tests/ts/**/*.test.{ts,tsx}'],
    environment: 'node'
  }
})
