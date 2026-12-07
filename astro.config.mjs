import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import { utf8TextHeadersPlugin } from './astro-preview.mjs';

/**
 * astro preview 時のみ静的プレビュー用 adapter entrypoint を差し込み、
 * Astro 7 が除外する vite.plugins 相当の UTF-8 Content-Type ヘッダーを preview でも適用する。
 * dev / build では adapter を設定せず純粋な static 出力を維持する。
 */
function utf8PreviewIntegration() {
  let isPreview = false;
  return {
    name: 'aramashi-utf8-preview',
    hooks: {
      'astro:config:setup'({ command }) {
        isPreview = command === 'preview';
      },
      'astro:config:done'({ setAdapter }) {
        if (!isPreview) return;
        setAdapter({
          name: 'aramashi-utf8-preview',
          previewEntrypoint: fileURLToPath(new URL('./astro-preview.mjs', import.meta.url)),
          entrypointResolution: 'auto',
          adapterFeatures: {
            buildOutput: 'static',
          },
          supportedAstroFeatures: {
            staticOutput: 'stable',
          },
        });
      },
    },
  };
}

export default defineConfig({
  output: 'static',
  site: process.env.SITE_URL || 'https://aramashi.app',
  base: process.env.BASE_PATH || '/',
  integrations: [utf8PreviewIntegration()],
  devToolbar: {
    enabled: false,
  },
  build: {
    format: 'directory',
  },
  server: {
    host: true,
    port: 4321,
    allowedHosts: true,
  },
  vite: {
    plugins: [utf8TextHeadersPlugin()],
    server: {
      allowedHosts: true,
    },
  },
});
