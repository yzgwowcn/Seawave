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

function standaloneSingleFilePlugin(): Plugin {
  return {
    name: 'vite-plugin-standalone-html',
    enforce: 'post',
    generateBundle(_options, bundle) {
      let jsCode = '';
      let cssCode = '';
      for (const [fileName, chunk] of Object.entries(bundle)) {
        if (chunk.type === 'chunk' && chunk.isEntry) {
          jsCode += chunk.code;
          delete bundle[fileName];
        } else if (chunk.type === 'asset' && fileName.endsWith('.css')) {
          cssCode += String(chunk.source);
          delete bundle[fileName];
        }
      }
      for (const [fileName, asset] of Object.entries(bundle)) {
        if (asset.type === 'asset' && fileName.endsWith('.html')) {
          let html = String(asset.source);
          // Remove external module script & stylesheet link tags emitted by Vite
          html = html.replace(/<script[^>]*type="module"[^>]*><\/script>\s*/gi, '');
          html = html.replace(/<link[^>]*rel="stylesheet"[^>]*>\s*/gi, '');
          html = html.replace(
            '</head>',
            `<style>\n${cssCode}\n</style>\n</head>`
          );
          // Use function replacer so `$` sequences inside minified JS are never interpreted as regex backreferences!
          html = html.replace('</body>', () => `<script>\n${jsCode}\n</script>\n</body>`);
          asset.source = html;
        }
      }
    },
  };
}

const isStandalone = process.env.VITE_STANDALONE === '1';

export default defineConfig({
  plugins: isStandalone ? [glslPlugin(), standaloneSingleFilePlugin()] : [glslPlugin()],
  server: {
    port: 5173,
    host: true,
  },
  build: {
    target: 'es2022',
    sourcemap: false,
    cssCodeSplit: !isStandalone,
    outDir: isStandalone ? 'dist-standalone' : 'dist',
    rollupOptions: isStandalone
      ? {
          output: {
            format: 'iife',
            name: 'SeawaveBundle',
            inlineDynamicImports: true,
          },
        }
      : undefined,
  },
});
