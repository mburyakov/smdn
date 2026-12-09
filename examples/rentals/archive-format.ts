import {zipSync, unzipSync, strToU8, strFromU8} from 'fflate';
import {validatePath} from '../cards/paths.js';
import {yieldForProgress, type ProgressReporter} from './progress.js';

export const archiveName = 'workspace.zip';
export const manifestName = '__smdn_archive__.json';
export const zipOptions = {level: 6 as const, mtime: new Date('1980-01-01T00:00:00Z')};
export async function contentVersion(bytes: Uint8Array<ArrayBuffer>) {
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
export function encodeArchive(files: Record<string, Uint8Array>, versions: Record<string, string>) {
    const entries = Object.fromEntries(Object.keys(files).sort().map(path => [validatePath(path), files[path]!]));
    return zipSync({...entries, [manifestName]: strToU8(JSON.stringify({format: 1, files: versions}))}, zipOptions);
}
export async function decodeArchive(bytes: Uint8Array, report?: ProgressReporter) {
    report?.({phase: 'unpack'});
    if (report) await yieldForProgress();
    const seen = new Set<string>();
    const files = unzipSync(bytes, {filter(entry) {
        validatePath(entry.name);
        if (seen.has(entry.name) || entry.name === archiveName || entry.name.split('/').some(part => part === 'legacy' || part.startsWith('.'))) throw new Error('Недопустимый файл в ZIP: ' + entry.name);
        seen.add(entry.name); return true;
    }});
    if (!files[manifestName]) throw new Error('В ZIP отсутствует манифест SMdN. Пересоберите архив служебным скриптом.');
    const manifest = JSON.parse(strFromU8(files[manifestName]));
    if (manifest.format !== 1 || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) throw new Error('Некорректный манифест ZIP');
    delete files[manifestName];
    const versions = manifest.files as Record<string, string>;
    if (Object.keys(files).length !== Object.keys(versions).length || !files['index.md']) throw new Error('ZIP не соответствует манифесту');
    let completed = 0;
    const total = Object.keys(files).length;
    report?.({phase: 'verify', completed, total});
    if (report) await yieldForProgress();
    await Promise.all(Object.entries(files).map(async ([path, data]) => {
        if (!Object.hasOwn(versions, path) || versions[path] !== await contentVersion(new Uint8Array(data))) throw new Error('Контрольная сумма ZIP не совпадает: ' + path);
        report?.({phase: 'verify', completed: ++completed, total});
    }));
    return {files, versions};
}
