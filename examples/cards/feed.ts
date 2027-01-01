import {readCards, type Card} from './cards.js';
import {cardDirectory} from './media.js';
import {validatePath} from './paths.js';
import {StorageError, type FileStore} from './storage.js';

const extensions = new Map([
    ['image/jpeg', 'jpg'], ['image/png', 'png'], ['image/webp', 'webp'], ['image/gif', 'gif'],
    ['image/avif', 'avif'], ['image/bmp', 'bmp'],
]);
export const photoTypes = [...extensions.keys()].join(',');

interface Photo {
    file: File;
    filename: string;
    uploads: Map<string, {filename: string; confirmed: boolean}>;
}

function photoName(file: File) {
    const ext = extensions.get(file.type);
    if (!ext) throw new Error('Неподдерживаемый формат фото: ' + file.name);
    const name = file.name;
    if (!name || name === '.' || name === '..' || /[/\\\p{Cc}]/u.test(name) || /^[a-z][a-z0-9+.-]*:/i.test(name)) {
        throw new Error('Недопустимое имя файла фото: ' + name);
    }
    // The local store derives the response MIME type from the extension.
    const suffix = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
    return name.includes('.') && (suffix === ext || (ext === 'jpg' && suffix === 'jpeg')) ? name : name + '.' + ext;
}

function availableName(original: string, taken: Set<string>, originals: Set<string>) {
    if (!taken.has(original)) return original;
    const dot = original.lastIndexOf('.');
    for (let n = 2; ; n++) {
        const candidate = original.slice(0, dot) + ' (' + n + ')' + original.slice(dot);
        if (!taken.has(candidate) && !originals.has(candidate)) return candidate;
    }
}

function imageLink(filename: string) {
    const url = filename.replace(/[%#?&<>]/g, encodeURIComponent);
    return '  ![Фото](' + (/[\s()]/.test(url) ? '<' + url + '>' : url) + ')';
}

// The composer takes plain text. Even a pasted CAT item must stay in the description.
function literal(line: string) {
    return line.replace(/[\\`*_[\]<>&]/g, '\\$&')
        .replace(/^([#+=~-])/, '\\$1').replace(/^(\d+)([.)])/, '$1\\$2')
        .replace(/^[ \t]+/, spaces => spaces.replaceAll(' ', '&#32;').replaceAll('\t', '&#9;'));
}

function append(source: string, name: string, description: string[], filenames: string[]) {
    const newline = source.match(/\r\n?|\n/)?.[0] ?? '\n';
    const lines = ['- [' + literal(name) + '](smdn: "name")'];
    if (description.length) lines.push('', ...description.map(line => line ? '  ' + literal(line) : ''));
    if (filenames.length) lines.push('', ...filenames.map(imageLink));
    const separator = !source || source.endsWith(newline + newline) ? '' : source.endsWith(newline) ? newline : newline + newline;
    return source + separator + lines.join(newline) + newline;
}

// Blob.text() would strip a leading BOM from the original file.
async function decode(blob: Blob) {
    return new TextDecoder('utf-8', {ignoreBOM: true, fatal: true}).decode(await blob.arrayBuffer());
}

async function sameBytes(left: Blob, right: Blob) {
    if (left.size !== right.size) return false;
    const bytes = new Uint8Array(await left.arrayBuffer());
    const other = new Uint8Array(await right.arrayBuffer());
    return bytes.every((byte, index) => byte === other[index]);
}

/** A single open document and its in-memory draft. No workspace scan or background writes. */
export class CardFeed {
    text = '';
    photos: Photo[] = [];
    cards: Card[] = [];
    sending = false;
    private current?: {source: string; version: string};

    constructor(readonly store: FileStore, readonly path: string) {
        if (!/\.md$/i.test(validatePath(path))) throw new Error('Ожидался Markdown-файл');
    }

    get loaded() { return !!this.current; }

    async load() {
        this.current = undefined;
        const resource = await this.store.read(this.path, {fresh: true});
        const source = await decode(resource.blob);
        this.cards = readCards(source, this.path);
        this.current = {source, version: resource.version};
    }

    private get lines() { return this.text.split(/\r\n?|\n/); }

    get name() {
        // Same whitespace normalization as smdn/ann plainText.
        return this.lines[0]!.replace(/\p{White_Space}+/gu, ' ').trim();
    }

    get problem(): string {
        if (this.store.readOnly) return 'Хранилище доступно только для чтения';
        if (!this.loaded) return 'Документ не загружен';
        const name = this.name;
        if (!name) return 'Укажите имя карточки в первой строке';
        if (this.cards.some(card => !card.use && card.name === name)) return 'Имя «' + name + '» уже занято';
        if (this.lines[1]?.trim()) return 'Оставьте пустую строку между названием и описанием';
        if (!this.photos.length) return '';
        if (!this.store.ensureDirectory || !this.store.writeBlob) return 'Хранилище не поддерживает загрузку фото';
        try { cardDirectory(this.path, name); }
        catch { return 'Для папки карточки нельзя использовать /, \\, управляющие символы, «.» или «..»'; }
        return '';
    }

    attach(files: File[]) {
        const photos: Photo[] = files.map(file => ({file, filename: photoName(file), uploads: new Map()}));
        this.photos.push(...photos);
    }

    private async uploadPhotos(directory: string) {
        await this.store.ensureDirectory!(directory);
        const {entries} = await this.store.list(directory);
        const taken = new Set(entries.map(entry => entry.name));
        const originals = new Set(this.photos.map(photo => photo.filename));
        const names: string[] = [];
        for (const photo of this.photos) {
            const previous = photo.uploads.get(directory);
            if (previous && taken.has(previous.filename)) {
                // A create may have succeeded even if its response was lost.
                if (!previous.confirmed) {
                    const existing = await this.store.read(directory + '/' + previous.filename, {within: directory, fresh: true});
                    previous.confirmed = await sameBytes(existing.blob, photo.file);
                }
                if (previous.confirmed) {
                    names.push(previous.filename);
                    continue;
                }
            }
            const filename = availableName(photo.filename, taken, originals);
            const upload = {filename, confirmed: false};
            photo.uploads.set(directory, upload);
            await this.store.writeBlob!(directory + '/' + filename, photo.file, null);
            upload.confirmed = true;
            taken.add(filename);
            names.push(filename);
        }
        return names;
    }

    async send() {
        if (this.sending) throw new Error('Идёт отправка');
        const problem = this.problem;
        if (problem) throw new Error(problem);
        this.sending = true;
        try {
            const {source, version} = this.current!;
            const name = this.name;
            // The draft separator is consumed here. append() supplies the CAT paragraph break.
            const description = this.lines.slice(2);
            const originals = this.photos.map(photo => photo.filename);
            let next = append(source, name, description, originals);
            let cards = readCards(next, this.path);
            if (cards.length !== this.cards.length + 1 || cards.at(-1)?.name !== name) {
                throw new Error('Не удалось добавить карточку. Проверьте разметку в конце документа.');
            }
            if (this.photos.length) {
                const filenames = await this.uploadPhotos(cardDirectory(this.path, name));
                if (filenames.some((filename, index) => filename !== originals[index])) {
                    next = append(source, name, description, filenames);
                    cards = readCards(next, this.path);
                }
            }
            let saved;
            try { saved = await this.store.write(this.path, next, version); }
            catch (error) {
                if (!(error instanceof StorageError) || ![409, 412].includes(error.status)) throw error;
                await this.load();
                if (error.status === 409 && this.current?.version === version) throw error;
                throw new Error('Документ изменился. Лента обновлена. ' + (this.problem || 'Повторите отправку.'));
            }
            // Drive reads back the file after updating it. Keep its bytes paired with its version.
            const actual = await decode(saved.blob);
            this.cards = actual === next ? cards : readCards(actual, this.path);
            this.current = {source: actual, version: saved.version};
            if (actual !== next) {
                throw new Error('Документ изменился после записи. Лента обновлена. ' + (this.problem || 'Проверьте карточку и повторите отправку.'));
            }
            this.text = '';
            this.photos = [];
        } finally { this.sending = false; }
    }
}
