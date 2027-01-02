// Builds the demo in demo/out: the app's own files, with demo.js in place of boot.js.
//   node demo/build.mjs
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
const at = path => new URL(path, import.meta.url);
await rm(at('out'), { recursive: true, force: true });
await mkdir(at('out/app/js'), { recursive: true });
await mkdir(at('out/demo'));
for (const name of ['ui', 'setup', 'connect', 'dom', 'vault', 'shares', 'crypto', 'codec', 'hosts', 'store', 'files', 'bytes'])
  await cp(at(`../app/js/${name}.js`), at(`out/app/js/${name}.js`));
await cp(at('../app/style.css'), at('out/app/style.css'));
await cp(at('demo.js'), at('out/demo/demo.js'));
const wasm = await readFile(at('../app/codec-share.wasm'));
await writeFile(at('out/demo/wasm.js'), `// app/codec-share.wasm\nexport const WASM = '${wasm.toString('base64')}';\n`);
await cp(at('index.html'), at('out/index.html'));
