import {createHash} from 'node:crypto';
import {mkdir, readFile, writeFile, copyFile, access, constants} from 'node:fs/promises';
import {dirname, basename, resolve, relative, extname} from 'node:path';
import {isPhoto, filesIn, urlPath} from './photos.mjs';
import {isListingId} from './listing_sources.mjs';
import {property} from './history.mjs';

const markdownLink = /(!?\[[^\]\n]*\])\((<[^>\n]+>|[^\s)]+)([^)]*)\)/g;
const normalize = text => String(text).replace(/\\([\\`*_[\]<>])/g, '$1').replace(/\s+/g, ' ').trim();
const comparable = text => normalize(text.replace(/^\s*(?:>\s*)+/gm, '').replace(/!?\[([^\]]*)\]\([^\n)]*\)/g, '$1')
    .replace(/ \((?:текст включён в эту карточку|история в UPD; исходник в локальном архиве|материалы включены в историю|содержимое перенесено в карточки|файл отсутствовал в исходном архиве)\)/g, ''));
const quote = text => text.split('\n').map(line => '  > ' + line).join('\n');
const machine = path => /(?:^|\/)(?:snapshots|scans|maintenance-snapshots|working-snapshots)(?:\/|$)/.test(path)
    || /(?:^|\/)(?:metadata|history|apartments|exclusion_statistics|photo_inventory)\.json$/.test(path);

/** Resolve all old links before publishing. Narrative documents become card text;
 * useful binary attachments move to the owner, with content-based deduplication. */
export function standaloneDocuments({archiveRoot, workFile, output, photos, canonical = id => id}) {
    const targets = new Map([...photos.byPath].map(([path, photo]) => [path, photo.path]));
    const hashes = new Map([...photos.byHash].map(([hash, photo]) => [hash, photo.path]));
    const names = new Map([...photos.byHash].map(([hash, photo]) => [photo.path, hash]));
    const warnings = [], missing = new Set();
    const existence = new Map();
    let archiveFiles;
    async function exists(path) {
        if (!existence.has(path)) existence.set(path, access(resolve(archiveRoot, path)).then(() => true, error => { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false; throw error; }));
        return existence.get(path);
    }
    async function attachment(path, owner) {
        if (targets.has(path)) return targets.get(path);
        let bytes;
        try { bytes = await readFile(resolve(archiveRoot, path)); }
        catch (error) { if (error.code === 'ENOENT' || error.code === 'EISDIR') { missing.add(path); return undefined; } throw error; }
        const hash = createHash('sha256').update(bytes).digest('hex');
        let target = hashes.get(hash);
        if (!target) {
            let name = basename(path), folder = isPhoto(path) ? 'images' : 'attachments';
            target = owner + '/' + folder + '/' + name;
            if (names.has(target) && names.get(target) !== hash) {
                name = basename(name, extname(name)) + '-' + hash.slice(0, 12) + extname(name);
                target = owner + '/' + folder + '/' + name;
            }
            names.set(target, hash); hashes.set(hash, target);
            await mkdir(dirname(resolve(output, target)), {recursive: true});
            await copyFile(resolve(archiveRoot, path), resolve(output, target), constants.COPYFILE_FICLONE);
        }
        targets.set(path, target);
        return target;
    }
    async function convert(source, file, origin, owner, seen, additions, terms) {
        const matches = [...source.matchAll(markdownLink)];
        let result = '', offset = 0;
        for (const match of matches) {
            result += source.slice(offset, match.index); offset = match.index + match[0].length;
            const [whole, label, address, suffix] = match;
            let url = address.replace(/^<|>$/g, '');
            if (/^(?:https?:|smdn|mailto:|tel:|#)/i.test(url)) { result += whole; continue; }
            let path;
            try {
                let originalOrigin = origin;
                const nestedArchive = originalOrigin.lastIndexOf('/bazaraki-archive/');
                if (nestedArchive >= 0) originalOrigin = originalOrigin.slice(nestedArchive + '/bazaraki-archive/'.length);
                else if (/(?:before-)?record\.md$/.test(originalOrigin) && /\/snapshots\/|\/before-update\/|before-record\.md$/.test(originalOrigin)) {
                    const id = originalOrigin.split('/').find(isListingId);
                    if (id) originalOrigin = id + '/record.md';
                } else if (originalOrigin.includes('/before/')) originalOrigin = originalOrigin.split('/before/').at(-1);
                const parsed = new URL(url, 'https://archive.invalid/' + originalOrigin);
                path = decodeURIComponent(parsed.pathname.slice(1));
                // Backups of bazaraki.md keep links relative to its original
                // directory, not to the folder where the backup was stored.
                if (path.includes('bazaraki-archive/')) path = path.slice(path.lastIndexOf('bazaraki-archive/') + 'bazaraki-archive/'.length);
                if (path === 'legacy/bazaraki.md') path = '@working';
            } catch { result += whole; continue; }
            if (origin === '@workspace' && !url.includes('legacy/') && !url.includes('bazaraki-archive/')) {
                if (/^(?:\.\.\/)*(?:scans|communications|complexes|research|interest-zones)\//.test(url)) path = decodeURIComponent(url.replace(/^(?:\.\.\/)+/, '').split(/[?#]/)[0]);
                else { result += whole; continue; }
            }
            if (path !== '@working' && !await exists(path)) {
                const fromRoot = decodeURIComponent(url.replace(/^(?:\.\.\/)+/, '').replace(/^\//, '').split(/[?#]/)[0]);
                if (await exists(fromRoot)) path = fromRoot;
                else {
                    // Some copied records retained the previous owner's ID in
                    // research links. Resolve only an unambiguous directory and
                    // filename match; never guess among equal basenames.
                    archiveFiles ??= filesIn(archiveRoot);
                    const suffix = path.split('/').slice(-2).join('/');
                    const candidates = (await archiveFiles).filter(file => relative(archiveRoot, file).endsWith('/' + suffix));
                    if (candidates.length === 1) path = relative(archiveRoot, candidates[0]);
                }
            }
            if (path === '@working' || /\.(?:md|txt)$/i.test(path)) {
                const other = path.split('/')[0];
                if (isListingId(other) && canonical(other) !== owner.replace(/^listings\//, '')) {
                    result += label.replace(/^!/, '') + '(<'+ urlPath(relative(dirname(file), 'listings/' + canonical(other) + '.md')) + '>)';
                    continue;
                }
                if (!seen.has(path)) {
                    seen.add(path);
                    try {
                        let content = await readFile(path === '@working' || path === 'bazaraki.md' ? workFile : resolve(archiveRoot, path), 'utf8');
                        if (!isListingId(other) && !path.startsWith('complexes/') && file !== 'index.md') {
                            // Global reports contain many unrelated apartments.
                            // Include the owner's sections and contact transcripts.
                            content = content.split(/(?=^#{1,6} )/m).filter(section => terms.some(term => section.includes(term))).join('\n');
                        }
                        if (content.trim()) {
                            const converted = await convert(content, file, path, owner, seen, additions, terms);
                            additions.push('  ### ' + label.replace(/^!?\[|\]$/g, ''), '', quote(converted), '');
                        }
                    } catch (error) { if (error.code === 'ENOENT' || error.code === 'EISDIR') missing.add(path); else throw error; }
                }
                result += label.replace(/^!?\[|\]$/g, '') + ' (текст включён в эту карточку)';
            } else if (/^bazaraki-apartments-.*\.pdf$/i.test(basename(path))) {
                result += label.replace(/^!?\[|\]$/g, '') + ' (содержимое перенесено в карточки)';
            } else if ((machine(path) || path.endsWith('.json')) && !/\.(?:png|jpe?g|webp|gif|avif|svg|pdf|mp4|webm|mov)$/i.test(path)) {
                // Machine snapshots are the input to the UPD subcards, never an
                // attachment dependency of the published workspace.
                result += label.replace(/^!?\[|\]$/g, '') + ' (история в UPD; исходник в локальном архиве)';
            } else if (/\.(?:pdf|mp4|webm|mov|png|jpe?g|webp|gif|avif|svg|geojson|zip)$/i.test(path)) {
                const target = await attachment(path, owner);
                result += target ? label.replace(/^!/, '') + '(<'+ urlPath(relative(dirname(file), target)) + '>' + suffix + ')' : label.replace(/^!?\[|\]$/g, '') + ' (файл отсутствовал в исходном архиве)';
            } else if (path.endsWith('/media/index.html')) {
                result += 'Видеотур (ссылка на оригинал видео приведена рядом)';
            } else {
                result += label.replace(/^!?\[|\]$/g, '') + ' (материалы включены в историю)';
            }
        }
        return result + source.slice(offset);
    }
    async function card(source, file, extraRecords = []) {
        const owner = file.replace(/\.md$/, '');
        const additions = [], seen = new Set();
        const terms = [canonical(basename(owner)), ...new Set((source.match(/(?:\+?357[ \d-]{8,14})/g) ?? []).map(phone => phone.trim()))];
        let result = await convert(source, file, '@workspace', owner, seen, additions, terms);
        let corpus = comparable(result + '\n' + additions.join('\n'));
        for (const entry of extraRecords) {
            const record = typeof entry === 'string' ? entry : entry.path;
            if (seen.has(record)) continue;
            seen.add(record);
            const original = typeof entry === 'string' ? await readFile(resolve(archiveRoot, record), 'utf8') : entry.text;
            const paragraphs = original.split(/\n\s*\n/).filter(paragraph => {
                const clean = comparable(paragraph);
                if (!clean || /^#{1,6} [^\n]*$/.test(paragraph.trim()) || (corpus.includes(clean) && !paragraph.includes('!['))) return false;
                corpus += '\n' + clean;
                return true;
            });
            if (!paragraphs.length) continue;
            const converted = await convert(paragraphs.join('\n\n'), file, record, owner, seen, additions, terms);
            const date = /\d{4}-\d{2}-\d{2}/.exec(record)?.[0];
            if (date) additions.push('  - UPD ' + property('type', 'update') + ' ' + property('date', date), '', ...converted.split('\n').map(line => '    > ' + line), '');
            else additions.push('  ### Сохранённые заметки и исследование', '', quote(converted), '');
        }
        return result.trimEnd() + '\n\n' + additions.join('\n') + '\n';
    }
    return {card, attachment, warnings, missing, targets, hashes};
}

/** Global research and old working documents can contain notes never copied to
 * a listing record. Route their unique paragraphs to the mentioned listings;
 * shared complex research belongs to its named location, other notes to index. */
export async function preserveGlobalNotes({archiveRoot, output, documents, listingIds, locationNames, canonical, files}) {
    const groups = new Map(), contents = new Map(), examined = new Map();
    const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const locations = new Map(locationNames.map(name => [slug(name), 'locations/' + name + '.md']));
    for (const file of files) {
        const path = relative(archiveRoot, file), first = path.split('/')[0];
        if (isListingId(first) || !/\.(?:md|txt)$/i.test(path) || /^(?:web-ui|catalogue)\//.test(path)) continue;
        const original = await readFile(file, 'utf8');
        // Old working selections have hundreds of adjacent list items. Treat
        // each as its own note rather than copying the whole selection into
        // every apartment mentioned anywhere in that list.
        const paragraphs = original.split(/\n\s*\n|\n(?=\s*[-*+] )/).flatMap(paragraph => {
            const rows = paragraph.split('\n');
            if (rows.length > 3 && rows.every(row => /^\s*\|/.test(row))) return rows.slice(2).map(row => [...rows.slice(0, 2), row].join('\n'));
            return [paragraph];
        });
        for (const paragraph of paragraphs) {
            if (!paragraph.trim() || /^#{1,6} [^\n]*$/.test(paragraph.trim())) continue;
            const mentioned = [...new Set((paragraph.match(/\b\d{6,8}\b/g) ?? path.match(/\b\d{6,8}\b/g) ?? []).map(canonical).filter(id => listingIds.has(id)))];
            const complex = path.startsWith('complexes/') ? locations.get(path.split('/')[1]) : undefined;
            const targets = complex ? [complex] : mentioned.length && mentioned.length <= 8 ? mentioned.map(id => 'listings/' + id + '.md') : ['index.md'];
            for (const target of targets) {
                if (!contents.has(target)) contents.set(target, comparable(await readFile(resolve(output, target), 'utf8')));
                const clean = comparable(paragraph);
                const seen = examined.get(target) ?? new Set();
                examined.set(target, seen);
                if (seen.has(clean)) continue;
                seen.add(clean);
                if (!clean || contents.get(target).includes(clean)) continue;
                const records = groups.get(target) ?? new Map();
                records.set(path, [...(records.get(path) ?? []), paragraph]);
                groups.set(target, records);
            }
        }
    }
    for (const [file, records] of groups) {
        const source = await readFile(resolve(output, file), 'utf8');
        const complete = await documents.card(source, file, [...records].map(([path, paragraphs]) => ({path, text: paragraphs.join('\n\n')})));
        await writeFile(resolve(output, file), complete);
    }
}

/** Images also occur in shared chats, complex dossiers and old global backups.
 * Retain every distinct original, including material without a surviving link. */
export async function preserveRemainingImages({archiveRoot, output, documents, listingIds, locationNames, canonical, files}) {
    const owners = new Map();
    const slug = name => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const places = new Map(locationNames.map(name => [slug(name), 'locations/' + name]));
    for (const file of files.filter(file => isPhoto(file) || /\.geojson$/i.test(file))) {
        const path = relative(archiveRoot, file);
        if (documents.targets.has(path)) continue;
        const segments = path.split('/');
        const listing = segments.map(canonical).find(id => listingIds.has(id)) ?? (path.match(/\b\d{6,8}\b/g) ?? []).map(canonical).find(id => listingIds.has(id));
        const complex = segments[0] === 'complexes' ? places.get(segments[1]) : undefined;
        const owner = listing ? 'listings/' + listing : complex ?? 'index';
        const count = documents.hashes.size;
        const target = await documents.attachment(path, owner);
        if (!target || documents.hashes.size === count) continue;
        const card = owner + '.md';
        const links = owners.get(card) ?? [];
        links.push({path, target}); owners.set(card, links);
    }
    for (const [file, links] of owners) {
        let source = await readFile(resolve(output, file), 'utf8');
        source += '\n  ## Дополнительные фотографии и карты\n\n';
        for (const {path, target} of links) {
            const label = path.replace(/[\\`*_[\]<>]/g, '\\$&');
            source += `  [${label}](<${urlPath(relative(dirname(file), target))}>).\n\n`;
        }
        await writeFile(resolve(output, file), source);
    }
    return {addedImages: [...owners.values()].reduce((count, links) => count + links.length, 0)};
}

/** Preserve substantive source notes that were never copied into record.md. */
export function additionalNotes(source, objects) {
    let corpus = normalize(source);
    const lines = [];
    const ignored = /^(?:id|archive_version|listing_ids|image_urls|image_count|source_platform|source_name|source_id|original_ad_id|last_seen_in_search_at|last_search_observed_at|current_search_attrs|sha256|sha1|md5|bytes|mime_type|message_id|method|http_status|archive|snapshot|snapshot_path|record_url)$/;
    function walk(value, path) {
        if (value === null || value === undefined) return;
        if (Array.isArray(value)) { value.forEach((value, i) => walk(value, path + ' · ' + (i + 1))); return; }
        if (typeof value === 'object') { for (const [key, child] of Object.entries(value)) if (!ignored.test(key)) walk(child, path ? path + ' · ' + key : key); return; }
        if (typeof value !== 'string' || !value.trim() || /^[a-f0-9]{32,64}$/i.test(value)) return;
        const clean = normalize(value);
        if (corpus.includes(clean)) return;
        corpus += '\n' + clean;
        lines.push('  > **' + path.replaceAll('_', ' ') + ':** ' + value.split('\n').join('\n  > '), '');
    }
    objects.forEach(object => walk(object, ''));
    return lines.length ? '\n  ## Дополнительные сведения из исходных записей\n\n' + lines.join('\n') : '';
}
