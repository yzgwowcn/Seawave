import { defineConfig, Plugin } from 'vite';

function glslPlugin(): Plugin {
  return {
    name: 'vite-plugin-raw-glsl',
    transform(src, id) {
      if (/\.(glsl|vert|frag)$/i.test(id)) {
        return {
          code: `export default ${JSON.stringify(src)};`,
          map: null,
        };
      }
      return null;
    },
  };
}

export default defineConfig({
  plugins: [glslPlugin()],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
