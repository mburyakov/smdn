import {mediaUrl} from '../cards/media.js';
import {directoryOf, normalizePath, validatePath} from '../cards/paths.js';

/** A reused photo keeps its owning listing, even when displayed by a duplicate. */
export function rentalMedia(file: string, owner: string | undefined, source: string) {
    if (!source.startsWith('../')) return {path: decodeURIComponent(mediaUrl(file, owner, source).slice(1)), within: directoryOf(file) + '/' + owner};
    let decoded: string;
    try { decoded = decodeURIComponent(source.split(/[?#]/, 1)[0]!); }
    catch { throw new Error('Фото: некорректное кодирование пути'); }
    if (!owner || /[\\\p{Cc}]/u.test(decoded)) throw new Error('Фото: недопустимый путь');
    const path = validatePath(normalizePath(directoryOf(file) + '/' + owner + '/' + decoded));
    const match = /^(listings|locations)\/([^/]+)\/images\/[^/]+$/.exec(path);
    if (!match) throw new Error('Фото должно принадлежать папке images одной из карточек');
    return {path, within: match[1] + '/' + match[2]};
}
