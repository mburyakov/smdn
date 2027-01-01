import {pathUrl} from './address.js';
import {validatePath} from './paths.js';

export interface FileEntry {name: string; path: string; kind: 'file' | 'directory'}
export interface Directory {name: string; id: string; entries: FileEntry[]}
export interface FileResource {blob: Blob; version: string}
export interface ReadProgress {loaded: number; total?: number}
export interface ReadOptions {within?: string; fresh?: boolean; onProgress?: (progress: ReadProgress) => void}

/** Count bytes while consuming the response, preserving the original media type. */
export async function responseBlob(response: Response, onProgress?: ReadOptions['onProgress']): Promise<Blob> {
    if (!onProgress) return response.blob();
    const header = response.headers.get('content-length'), length = header === null ? undefined : Number(header);
    const encoding = response.headers.get('content-encoding');
    const total = length !== undefined && Number.isFinite(length) && length >= 0 && (!encoding || encoding === 'identity') ? length : undefined;
    onProgress({loaded: 0, total});
    if (!response.body) {
        const blob = await response.blob(); onProgress({loaded: blob.size, total: total ?? blob.size}); return blob;
    }
    const reader = response.body.getReader(), chunks: Uint8Array<ArrayBuffer>[] = [];
    let loaded = 0, lastReport = performance.now();
    try {
        while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            chunks.push(new Uint8Array(value)); loaded += value.byteLength;
            if (performance.now() - lastReport >= 100) {onProgress({loaded, total}); lastReport = performance.now();}
        }
    } finally {reader.releaseLock();}
    onProgress({loaded, total: total ?? loaded});
    return new Blob(chunks, {type: response.headers.get('content-type') ?? ''});
}

/** Storage knows bytes and opaque versions, never Markdown or cards. */
export interface FileStore {
    readonly readOnly?: boolean;
    readonly refreshIntervalMs?: number;
    list(directory: string): Promise<Directory>;
    read(path: string, options?: ReadOptions): Promise<FileResource>;
    write(path: string, content: string, version: string | null): Promise<FileResource>;
    ensureDirectory?(path: string): Promise<void>;
    writeBlob?(path: string, content: Blob, version: string | null): Promise<FileResource>;
}

/** A published workspace needs no directory API or application server. */
export class StaticFileStore implements FileStore {
    readonly readOnly = true;

    private constructor(private base: URL, private name: string, private files: Readonly<Record<string, string>>) {}

    static async open(base: URL): Promise<StaticFileStore> {
        const response = await fetch(new URL('manifest.json', base), {cache: 'no-store'});
        if (!response.ok) throw new StorageError(response.status, 'Не удалось открыть список файлов');
        const manifest = await response.json() as {name: string; files: Record<string, string>};
        if (typeof manifest.name !== 'string' || !manifest.files || typeof manifest.files !== 'object' || Array.isArray(manifest.files)) {
            throw new Error('Некорректный список файлов');
        }
        for (const [path, version] of Object.entries(manifest.files)) {
            validatePath(path);
            if (typeof version !== 'string') throw new Error('Некорректная версия файла');
        }
        return new StaticFileStore(base, manifest.name, manifest.files);
    }

    async list(directory: string): Promise<Directory> {
        validatePath(directory, true);
        const prefix = directory ? directory + '/' : '';
        const entries = new Map<string, FileEntry>();
        for (const path of Object.keys(this.files)) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length);
            const name = rest.split('/')[0]!;
            entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});
        }
        if (directory && !entries.size) throw new StorageError(404, 'Папка не найдена');
        return {name: this.name, id: 'static:' + directory, entries: [...entries.values()]};
    }

    async read(path: string, options: ReadOptions = {}): Promise<FileResource> {
        validatePath(path);
        if (options.within !== undefined) {
            validatePath(options.within);
            if (!path.startsWith(options.within + '/')) throw new StorageError(403, 'Файл находится за пределами разрешённой папки');
        }
        if (!Object.hasOwn(this.files, path)) throw new StorageError(404, 'Файл не найден');
        const response = await fetch(new URL(pathUrl(path).slice(1), this.base));
        if (!response.ok) throw new StorageError(response.status, 'Не удалось прочитать файл');
        return {blob: await responseBlob(response, options.onProgress), version: this.files[path]!};
    }

    async write(_path: string, _content: string, _version: string | null): Promise<FileResource> {
        throw new StorageError(405, 'Опубликованный пример доступен только для чтения');
    }
}

export async function openFileStore(configUrl: URL): Promise<FileStore> {
    const response = await fetch(configUrl, {cache: 'no-store'});
    if (!response.ok) throw new StorageError(response.status, 'Не удалось загрузить настройки хранилища');
    const config = await response.json() as {type: string; base: string};
    if (typeof config.base !== 'string' || !config.base.endsWith('/')) throw new Error('Некорректный адрес хранилища');
    const base = new URL(config.base, configUrl);
    if (config.type === 'http') return new HttpFileStore(base);
    if (config.type === 'static') return StaticFileStore.open(base);
    throw new Error('Неизвестный тип хранилища');
}

export class StorageError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

export class HttpFileStore implements FileStore {
    constructor(private base: URL) {}

    private url(path: string, directory = false): URL {
        validatePath(path, directory);
        return new URL(pathUrl(path).slice(1) + (directory && path ? '/' : ''), this.base);
    }

    private async request(url: URL, init?: RequestInit): Promise<Response> {
        const response = await fetch(url, {cache: 'no-store', ...init});
        if (!response.ok) throw new StorageError(response.status, await response.text() || response.statusText);
        return response;
    }

    async list(directory: string): Promise<Directory> {
        const response = await this.request(this.url(directory, true), {headers: {Accept: 'application/json'}});
        return response.json() as Promise<Directory>;
    }

    async ensureDirectory(path: string): Promise<void> {
        await this.request(this.url(path), {method: 'MKCOL'});
    }

    private async resource(response: Response, onProgress?: ReadOptions['onProgress']): Promise<FileResource> {
        const version = response.headers.get('etag');
        if (!version) throw new Error('Хранилище не вернуло версию файла');
        return {blob: await responseBlob(response, onProgress), version};
    }

    async read(path: string, options: ReadOptions = {}): Promise<FileResource> {
        const url = this.url(path);
        if (options.within !== undefined) {
            validatePath(options.within);
            if (!path.startsWith(options.within + '/')) throw new StorageError(403, 'Файл находится за пределами разрешённой папки');
            url.searchParams.set('within', options.within);
        }
        return this.resource(await this.request(url), options.onProgress);
    }

    async write(path: string, content: string, version: string | null): Promise<FileResource> {
        return this.writeBlob(path, new Blob([content], {type: 'text/plain; charset=utf-8'}), version);
    }

    async writeBlob(path: string, content: Blob, version: string | null): Promise<FileResource> {
        return this.resource(await this.request(this.url(path), {
            method: 'PUT', headers: {
                'Content-Type': content.type || 'application/octet-stream',
                ...(version === null ? {'If-None-Match': '*'} : {'If-Match': version}),
            }, body: content,
        }));
    }
}
