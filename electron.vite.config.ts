import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

const shared = resolve(__dirname, 'src/shared')
const worldhubKit = resolve(__dirname, 'vendor/worldhub-kit')

export default defineConfig({
  main: {
    resolve: { alias: { '@shared': shared, '@worldhub-kit': worldhubKit } }
  },
  preload: {
    resolve: { alias: { '@shared': shared } }
  },
  renderer: {
    resolve: { alias: { '@shared': shared } },
    plugins: [react()]
  }
})
