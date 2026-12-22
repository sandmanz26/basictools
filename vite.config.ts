/// <reference types="vitest/config" />
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { defineConfig } from 'vite'

// Version code shown in the app (avatar menu): short git commit + build time. On Vercel the commit comes from VERCEL_GIT_COMMIT_SHA.
const commit = (process.env.VERCEL_GIT_COMMIT_SHA || (() => { try { return execSync('git rev-parse HEAD').toString().trim() } catch { return 'dev' } })()).slice(0, 7)

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __APP_COMMIT__: JSON.stringify(commit), __APP_BUILT_AT__: JSON.stringify(new Date().toISOString()) },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id: string) => {
          if (id.includes('@tiptap') || id.includes('prosemirror')) return 'editor'
          if (id.includes('@azure/msal')) return 'msal'
          if (id.includes('react-router') || id.includes('node_modules/react/') || id.includes('react-dom')) return 'react'
        },
      },
    },
  },
  test: { environment: 'node', include: ['src/**/*.test.ts'] },
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
})
