import {createHash} from 'node:crypto';
import {mkdir, readdir, readFile, copyFile, constants} from 'node:fs/promises';
import {basename, dirname, extname, relative, resolve} from 'node:path';

export const isPhoto = name => /\.(?:webp|jpe?g|png|gif|avif|svg)$/i.test(name);
export const urlPath = path => path.split('/').map(encodeURIComponent).join('/');
export async function filesIn(root) {
    const result = [];
    async function visit(directory) {
        for (const entry of await readdir(directory, {withFileTypes: true}).catch(error => { if (error.code === 'ENOENT') return []; throw error; })) {
            const file = resolve(directory, entry.name);
            if (entry.isDirectory()) await visit(file);
            else if (entry.isFile()) result.push(file);
        }
    }
    await visit(root);
    return result.sort();
}
export async function jsonFile(file, fallback = null) {
    try { return JSON.parse(await readFile(file, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
export function sourceImages(data) {
    const d = data?.data ?? data;
    if (!d || typeof d !== 'object') return undefined;
    const images = d.gallery?.full ?? d.image_urls ?? d.dld?.Images?.map(image => image.Url);
    if (Array.isArray(images)) return images.filter(url => typeof url === 'string');
    // The API image list is a property gallery. DOM image lists also include
    // logos, maps and unrelated suggestions and must never be treated as one.
    if (Array.isArray(d.images) && d.images.every(image => typeof image?.orig === 'string')) return d.images.map(image => image.orig);
    return undefined;
}
export function originalPhotoName(url, fallback) {
    try {
        const name = decodeURIComponent(new URL(url).pathname.split('/').at(-1));
        if (isPhoto(name) && !/[/\\\p{Cc}]/u.test(name) && name.length < 220) return name;
    } catch { /* An unknown source retains the existing filename. */ }
    return fallback;
}

/** One physical image per SHA-256, owned by a listing; source filenames survive. */
export async function collectPhotos({archiveRoot, output, originals, canonical}) {
    const byPath = new Map(), byUrl = new Map(), byHash = new Map(), names = new Map();
    for (const [id, metadata] of [...originals].sort(([a], [b]) => a.localeCompare(b, 'en', {numeric: true}))) {
        const directory = resolve(archiveRoot, id);
        const files = (await filesIn(directory)).filter(file => isPhoto(file) && /^(?:images|before-images|images-before|stale-current-images)$/.test(basename(dirname(file)))
            && (dirname(file) === resolve(directory, 'images') || relative(directory, file).startsWith('snapshots/')));
        // Current files win ownership over their snapshot copies.
        files.sort((a, b) => Number(relative(directory, a).startsWith('snapshots/')) - Number(relative(directory, b).startsWith('snapshots/')) || a.localeCompare(b));
        for (const file of files) {
            const parent = dirname(dirname(file));
            let data = parent === directory ? metadata : undefined;
            if (!data) {
                const metadataNames = basename(dirname(file)) === 'images' ? ['metadata.json', 'source.json', 'before-metadata.json', 'metadata-before.json'] : ['before-metadata.json', 'metadata-before.json', 'metadata.json', 'source.json'];
                for (const name of metadataNames) {
                    data = await jsonFile(resolve(parent, name));
                    if (sourceImages(data)?.length) break;
                }
            }
            const urls = sourceImages(data);
            const position = /^\d+\./.test(basename(file)) ? Number.parseInt(basename(file)) - 1 : -1;
            const url = position >= 0 ? urls?.[position] : urls?.find(url => originalPhotoName(url, '') === basename(file));
            const bytes = await readFile(file), hash = createHash('sha256').update(bytes).digest('hex');
            let photo = byHash.get(hash);
            if (!photo) {
                const owner = canonical(id);
                let name = originalPhotoName(url, basename(file));
                const wanted = `listings/${owner}/images/${name}`;
                if (names.has(wanted) && names.get(wanted) !== hash) name = basename(name, extname(name)) + '-' + hash.slice(0, 12) + extname(name);
                const path = `listings/${owner}/images/${name}`;
                names.set(path, hash);
                photo = {path, hash, bytes: bytes.length};
                byHash.set(hash, photo);
                await mkdir(dirname(resolve(output, path)), {recursive: true});
                await copyFile(file, resolve(output, path), constants.COPYFILE_FICLONE);
            }
            byPath.set(relative(archiveRoot, file), photo);
            if (url) {
                const candidates = byUrl.get(url) ?? [];
                candidates.push({photo, file: relative(archiveRoot, file)});
                byUrl.set(url, candidates);
            }
        }
    }
    return {byPath, byUrl, byHash};
}
