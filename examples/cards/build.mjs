import {build} from 'esbuild';
import {copyFile, mkdir, writeFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

await mkdir(new URL('./dist/', import.meta.url), {recursive: true});
await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    entryPoints: ['public/app.js'], outfile: 'dist/app.js', bundle: true,
    platform: 'browser', format: 'esm', target: 'es2023', sourcemap: true,
});
for (const name of ['index.html', 'style.css']) {
    await copyFile(new URL('./public/' + name, import.meta.url), new URL('./dist/' + name, import.meta.url));
}
for (const name of ['storage.json', 'local-storage.json']) {
    await writeFile(new URL('./dist/' + name, import.meta.url), JSON.stringify({type: 'http', base: './files/'}));
}
