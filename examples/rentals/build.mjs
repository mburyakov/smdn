import {build} from 'esbuild';
import {mkdir, copyFile, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

for (const path of ['./.env.local', '../cards/.env.local']) {
    try { process.loadEnvFile(fileURLToPath(new URL(path, import.meta.url))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
}
const root = new URL('./', import.meta.url);
await mkdir(new URL('dist/', root), {recursive: true});
await build({absWorkingDir: fileURLToPath(root), entryPoints: ['public/catalogue.js'], outfile: 'dist/app.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2023', sourcemap: true});
for (const name of ['index.html', 'style.css']) await copyFile(new URL('public/' + name, root), new URL('dist/' + name, root));
await writeFile(new URL('dist/style.css', root), await readFile(new URL('public/style.css', root), 'utf8') + '\n' + await readFile(new URL('node_modules/leaflet/dist/leaflet.css', root), 'utf8'));
await copyFile(new URL('../cards/public/_headers', root), new URL('dist/_headers', root));
await writeFile(new URL('dist/local-storage.json', root), JSON.stringify({type: 'http', base: './files/'}));
await writeFile(new URL('dist/storage.json', root), JSON.stringify({type: 'static', base: './workspace/'}));
await writeFile(new URL('dist/google.json', root), JSON.stringify({
    clientId: process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '',
    apiKey: process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY || '',
}));
const output = new URL('dist/workspace/', root), sample = new URL('workspaces/sample/', root);
await rm(output, {recursive: true, force: true});
const files = Object.create(null);
const at = (base, path) => new URL(path.split('/').map(encodeURIComponent).join('/'), base);
async function copy(directory = '') {
    await mkdir(at(output, directory), {recursive: true});
    for (const entry of await readdir(at(sample, directory), {withFileTypes: true})) {
        const path = directory + entry.name;
        if (entry.isDirectory()) await copy(path + '/');
        else if (entry.isFile()) {
            const content = await readFile(at(sample, path));
            await writeFile(at(output, path), content);
            files[path] = '"' + createHash('sha256').update(content).digest('hex') + '"';
        }
    }
}
await copy();
execFileSync(process.execPath, ['--import', 'tsx', 'pack.ts', fileURLToPath(output)], {cwd: fileURLToPath(root)});
files['workspace.zip'] = '"' + createHash('sha256').update(await readFile(new URL('workspace.zip', output))).digest('hex') + '"';
await writeFile(new URL('manifest.json', output), JSON.stringify({name: 'Каталог аренды · пример', files}, null, 2));
