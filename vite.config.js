import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
// base './' keeps every link relative, so the site works under /ScreenToll/ and on localhost.
// public/ is copied as is: assets/config.js stays a plain script that the page loads at run time.
export default defineConfig({ base: './', plugins: [react()], server: { port: 5190 }, preview: { port: 5190 } });
