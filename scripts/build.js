import { build } from 'esbuild'
for (const file of ['worker.js', 'content.ts']) {
  await build({
    entryPoints: ['extension/' + file],
    bundle: true,
    platform: 'browser',
    target: 'chrome120',
    outdir: 'dist',
    format: 'iife',
    minify: true,
    legalComments: 'eof',
  })
}
