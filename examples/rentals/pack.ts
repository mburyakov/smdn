import {readdir, readFile, writeFile, rename, rm} from 'node:fs/promises';
import {resolve, relative} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash, randomUUID} from 'node:crypto';
import {archiveName, manifestName, encodeArchive} from './archive-format.js';

/** A generated transport copy; readable source files keep their normal paths. */
export async function buildArchive(folder: string) {
    const root = resolve(folder), files: Record<string, Uint8Array> = Object.create(null), versions: Record<string, string> = Object.create(null);
    async function walk(directory: string) {
        for (const entry of (await readdir(directory, {withFileTypes: true})).sort((a, b) => a.name.localeCompare(b.name))) {
            if (entry.name.startsWith('.') || ['legacy', 'updates', 'history.md'].includes(entry.name) || entry.name === archiveName || entry.name === manifestName) continue;
            const absolute = resolve(directory, entry.name), path = relative(root, absolute).split('\\').join('/');
            if (entry.isSymbolicLink()) throw new Error('Символическая ссылка в workspace: ' + path);
            if (entry.isDirectory()) await walk(absolute);
            else if (entry.isFile() && /\.(?:md|json|geojson|txt|csv|ya?ml)$/i.test(entry.name)) {
                const data = await readFile(absolute); files[path] = data;
                versions[path] = createHash('sha256').update(data).digest('hex');
            }
        }
    }
    await walk(root);
    if (!files['index.md']) throw new Error('В workspace отсутствует index.md');
    const bytes = encodeArchive(files, versions), path = resolve(root, archiveName);
    const previous = await readFile(path).catch(error => {if (error.code !== 'ENOENT') throw error; return undefined;});
    const changed = !previous || !previous.equals(bytes);
    if (changed) {
        const temporary = resolve(root, '.' + archiveName + '.' + randomUUID() + '.tmp');
        try {await writeFile(temporary, bytes, {flag: 'wx'}); await rename(temporary, path);}
        finally {await rm(temporary, {force: true});}
    }
    return {path: archiveName, files: Object.keys(files).length, sourceBytes: Object.values(files).reduce((sum, data) => sum + data.byteLength, 0), bytes: bytes.byteLength, changed};
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    if (!process.argv[2]) throw new Error('npm run pack -- <workspace>');
    console.log(JSON.stringify(await buildArchive(process.argv[2]), null, 2));
}
