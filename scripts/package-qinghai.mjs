import {readFile,writeFile} from 'node:fs/promises';
const folder='dist/qinghai/';
const page=await readFile('scripts/qinghai-preview.html','utf8');
const module=await readFile(folder+'seawave.mjs');
await writeFile(folder+'index.html',page);
// The offline preview uses the same lazy entry, without file:// module fetches.
await writeFile(folder+'offline.html',page.replace("'./seawave.mjs'", "'data:text/javascript;base64,"+module.toString('base64')+"'"));
