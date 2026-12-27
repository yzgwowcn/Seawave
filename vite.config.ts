import { defineConfig, Plugin } from 'vite';

function glslPlugin(): Plugin {
  return {
    name: 'vite-plugin-raw-glsl',
    transform(src, id) {
      if (/\.(glsl|vert|frag)$/i.test(id)) {
        return {
          code: `export default ${JSON.stringify(src.replace(/\/\/[^\n]*/g,'').replace(/^[ \t]+/gm,'').replace(/\n{2,}/g,'\n'))};`,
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
          // Escape any literal </script> inside bundled strings and use function replacer so `$` sequences are preserved
          const safeJsCode = jsCode.replace(/<\/script/gi, '<\\/script');
          html = html.replace('</body>', () => `<script>\n${safeJsCode}\n</script>\n</body>`);
          asset.source = html;
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  if (mode === 'qinghai') {
    return {
      plugins: [glslPlugin()],
      build: {
        target: 'es2022',
        outDir: 'dist/qinghai',
        lib: { entry: 'src/qinghai/index.ts', formats: ['es'], fileName: () => 'seawave.mjs' },
        minify: true,
        rollupOptions: { output: { inlineDynamicImports: true } }
      }
    };
  }
  const isStandalone =
    mode === 'standalone' || process.env.VITE_STANDALONE === '1';

  return {
    plugins: isStandalone
      ? [glslPlugin(), standaloneSingleFilePlugin()]
      : [glslPlugin()],
    server: {
      port: 5173,
      host: true,
    },
    build: {
      target: 'es2022',
      assetsInlineLimit: isStandalone ? Number.MAX_SAFE_INTEGER : 4096,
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
  };
});
