import {directoryOf, normalizePath} from './paths.js';
import {pathUrl} from './address.js';

/** Paths here are decoded filesystem names, never URLs. */
export function cardDirectory(file: string, card: string) {
    if (!card || card === '.' || card === '..' || /[/\\\p{Cc}]/u.test(card)) {
        throw new Error('Для фото имя карточки должно быть допустимым именем папки без / и \\');
    }
    return normalizePath(directoryOf(file) + '/' + card);
}

export function mediaLocation(file: string, card: string, path: string) {
    const directory = cardDirectory(file, card);
    if (!path || /^(?:\/|[a-z][a-z0-9+.-]*:)/i.test(path) || /[\\\p{Cc}]/u.test(path)
        || path.split('/').includes('..')) {
        throw new Error('Фото: разрешён только относительный путь внутри папки карточки');
    }
    const normalized = normalizePath(path);
    if (!normalized || path.endsWith('/')) throw new Error('Фото: укажите имя файла');
    return {directory, path: normalized, file: directory + '/' + normalized};
}

/** Markdown destinations use URL escaping; decode exactly once before validation. */
export function mediaUrl(file: string, card: string | undefined, source: string): string {
    if (!card) throw new Error('Фото должно находиться внутри карточки с name или use');
    let path: string;
    try { path = decodeURIComponent(source.split(/[?#]/, 1)[0]!); }
    catch { throw new Error('Фото: некорректное кодирование пути'); }
    const location = mediaLocation(file, card, path);
    return pathUrl(location.file);
}
