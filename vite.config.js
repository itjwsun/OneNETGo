import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { platformBatchPlugin } from './server/batchApi.js'
import { onenetProxyPlugin } from './server/onenetProxy.js'
import { platformStorePlugin } from './server/platformStore.js'
import { ONENET_TEST_ORIGIN } from './src/config.js'

const target = process.env.VITE_ONENET_TARGET || ONENET_TEST_ORIGIN

const apiProxy = {
  '/api': {
    target,
    changeOrigin: true,
    secure: true,
    rewrite: (path) => path.replace(/^\/api/, ''),
    configure(proxy) {
      proxy.on('proxyReq', (proxyReq) => {
        proxyReq.removeHeader('origin')
        proxyReq.removeHeader('referer')
      })
    },
  },
}

export default defineConfig({
  plugins: [vue(), onenetProxyPlugin(), platformStorePlugin(), platformBatchPlugin()],
  server: {
    port: 5173,
    proxy: apiProxy,
    watch: {
      ignored: ['**/data/**'],
    },
  },
  preview: {
    proxy: apiProxy,
  },
})
