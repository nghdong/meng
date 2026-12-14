import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  define: { __MENG_BUILD__: JSON.stringify(process.env.MENG_BUILD ?? 'dev') },
  build: { outDir: 'dist', emptyOutDir: true },
});
