import {build} from 'esbuild';
import {copyFile, mkdir, readdir, readFile, writeFile, rm} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

try { process.loadEnvFile(fileURLToPath(new URL('./.env.local', import.meta.url))); }
catch (error) { if (error.code !== 'ENOENT') throw error; }

await mkdir(new URL('./dist/', import.meta.url), {recursive: true});
await build({
    absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
    entryPoints: ['public/app.js', 'public/feed/app.js'], outbase: 'public', outdir: 'dist', bundle: true,
    platform: 'browser', format: 'esm', target: 'es2023', sourcemap: true,
});
for (const name of ['index.html', 'style.css', 'feed/index.html', 'feed/style.css',
    'feed/manifest.webmanifest', 'feed/icon-192.png', 'feed/icon-512.png']) {
    await copyFile(new URL('./public/' + name, import.meta.url), new URL('./dist/' + name, import.meta.url));
}
await copyFile(new URL('./public/_headers', import.meta.url), new URL('./dist/_headers', import.meta.url));
await writeFile(new URL('./dist/storage.json', import.meta.url), JSON.stringify({type: 'static', base: './workspace/'}) + '\n');
await writeFile(new URL('./dist/local-storage.json', import.meta.url), JSON.stringify({type: 'http', base: './files/'}) + '\n');
await writeFile(new URL('./dist/google.json', import.meta.url), JSON.stringify({
    clientId: process.env.GOOGLE_CLIENT_ID || process.env.VITE_GOOGLE_CLIENT_ID || '',
    apiKey: process.env.GOOGLE_API_KEY || process.env.VITE_GOOGLE_API_KEY || '',
}) + '\n');

// Publish only the demonstration workspace. Local notes never enter dist/.
const sample = new URL('./workspaces/notes/sample/', import.meta.url);
const output = new URL('./dist/workspace/', import.meta.url);
await rm(output, {recursive: true, force: true});
await mkdir(output, {recursive: true});
const files = Object.create(null);
const workspaceUrl = (base, path) => new URL(path.split('/').map(encodeURIComponent).join('/'), base);
async function copyWorkspace(directory = '') {
    for (const entry of await readdir(workspaceUrl(sample, directory), {withFileTypes: true})) {
        if (entry.name.startsWith('.')) continue;
        const path = directory + entry.name;
        if (entry.isDirectory()) {
            await mkdir(workspaceUrl(output, path + '/'), {recursive: true});
            await copyWorkspace(path + '/');
        } else if (entry.isFile()) {
            const content = await readFile(workspaceUrl(sample, path));
            await writeFile(workspaceUrl(output, path), content);
            files[path] = '"' + createHash('sha256').update(content).digest('hex') + '"';
        }
    }
}
await copyWorkspace();
await writeFile(new URL('manifest.json', output), JSON.stringify({name: 'Пример карточек', files}, null, 2) + '\n');
