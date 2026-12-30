import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import type { UserConfig } from 'electron-vite';
import type { ConfigEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { bundledNotices } from './bundledNotices';
import { officeViewerFixes } from './officeViewerFixes';
import { userGuideAssets } from './userGuideAssets';

const appRoot = resolve(import.meta.dirname, '..');

// 빌드 단계에서 개발 예외를 제거해 제품 실행에 개발 URL/CSP를 열지 않습니다.
export default defineConfig(({ command }: ConfigEnv): UserConfig => {
  const isDevelopment = command === 'serve';
  const contracts = resolve(appRoot, 'src/shared/contracts');
  const policy = [
    "default-src 'none'",
    `script-src 'self'${isDevelopment ? " 'unsafe-inline'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self'",
    `connect-src ${isDevelopment ? "'self' ws://127.0.0.1:5173" : "'none'"}`,
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
    "frame-src 'self'",
  ].join('; ');

  return {
    main: {
      define: { __WIKI_DEV__: JSON.stringify(isDevelopment) },
      resolve: {
        alias: {
          '@contracts': contracts,
          '@main': resolve(appRoot, 'src/main'),
        },
      },
    },
    preload: {
      resolve: { alias: { '@contracts': contracts } },
      build: {
        // sandbox preload에서 외부 require 없이 IPC 계약 검증을 실행합니다.
        externalizeDeps: { exclude: ['zod'] },
        rolldownOptions: {
          output: {
            format: 'cjs',
            entryFileNames: 'index.cjs',
            codeSplitting: false,
          },
        },
      },
    },
    renderer: {
      resolve: {
        alias: {
          '@contracts': contracts,
          '@renderer': resolve(appRoot, 'src/renderer'),
        },
      },
      server: { host: '127.0.0.1', port: 5173, strictPort: true },
      // 미리 묶으면 officeViewerFixes가 개발 화면에 적용되지 않습니다.
      optimizeDeps: { exclude: ['@silurus/ooxml'] },
      build: {
        // 묶어 넣은 라이브러리의 라이선스를 앱과 함께 배포합니다.
        license: { fileName: 'licenses.md' },
        rolldownOptions: {
          input: {
            index: resolve(appRoot, 'src/renderer/index.html'),
            // Word·Excel·PPT를 그림으로 바꾸는 숨은 창입니다.
            office: resolve(appRoot, 'src/renderer/office-viewer/index.html'),
          },
        },
      },
      plugins: [
        react(),
        tailwindcss(),
        userGuideAssets(),
        bundledNotices(),
        officeViewerFixes(),
        {
          name: 'wiki-content-security-policy',
          transformIndexHtml: (html: string): string =>
            html.replace('__WIKI_CSP__', policy),
        },
      ],
    },
  };
});
