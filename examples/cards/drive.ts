import {StorageError, responseBlob, type FileStore, type Directory, type FileResource, type ReadOptions} from './storage.js';
import {directoryOf, validatePath} from './paths.js';

const API = 'https://www.googleapis.com/drive/';
const UPLOAD = 'https://www.googleapis.com/upload/drive/';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,parents,version,size,trashed,resourceKey,capabilities(canEdit,canAddChildren)';
const VERSIONED_FIELDS = 'id,title,mimeType,parents(id),version,fileSize,labels(trashed),resourceKey,capabilities(canEdit,canAddChildren),etag';
interface VersionedDriveFile {
    id: string; title: string; mimeType: string; parents?: {id: string}[]; version?: string; fileSize?: string;
    labels?: {trashed?: boolean}; capabilities?: DriveFile['capabilities']; etag?: string; resourceKey?: string;
}
export interface DriveFile {
    id: string; name: string; mimeType: string; parents?: string[]; version?: string; size?: string; trashed?: boolean; resourceKey?: string;
    capabilities?: {canEdit?: boolean; canAddChildren?: boolean};
}
const quote = (value: string) => value.replaceAll('\\', '\\\\').replaceAll("'", "\\'");

export class DriveClient {
    readonly anonymous: boolean;
    private resourceKeys = new Map<string, string>();

    constructor(private access: (() => string) | {apiKey: string}, private fetcher: typeof fetch = fetch, private unauthorized: (token?: string) => void = () => {}) {
        this.anonymous = typeof access !== 'function';
        if (typeof access !== 'function' && !access.apiKey) throw new Error('Не задан GOOGLE_API_KEY');
    }

    setResourceKey(id: string, key: string) {
        if (!/^[\w-]+$/.test(id) || !/^[\w-]+$/.test(key)) throw new Error('Некорректный ключ доступа к папке Google Drive');
        this.resourceKeys.set(id, key);
    }

    private rememberKey(file: DriveFile) {
        if (file.resourceKey) this.setResourceKey(file.id, file.resourceKey);
        return file;
    }

    async request(url: URL, init: RequestInit = {}, resourceIds?: readonly string[]): Promise<Response> {
        const headers = new Headers(init.headers);
        let token: string | undefined;
        if (typeof this.access === 'function') {
            try { token = this.access(); }
            catch (error) {
                if (error instanceof StorageError && error.status === 401) this.unauthorized();
                throw error;
            }
            headers.set('Authorization', 'Bearer ' + token);
        }
        else {
            if (!['GET', 'HEAD'].includes((init.method ?? 'GET').toUpperCase())) throw new StorageError(405, 'Просмотр без входа доступен только для чтения');
            url = new URL(url);
            url.searchParams.set('key', this.access.apiKey);
            headers.delete('Authorization');
        }
        const id = url.pathname.split('/files/')[1];
        const keys = (resourceIds ?? (id ? [decodeURIComponent(id)] : [])).flatMap(id => {
            const key = this.resourceKeys.get(id);
            return key ? [id + '/' + key] : [];
        });
        if (keys.length) headers.set('X-Goog-Drive-Resource-Keys', keys.join(','));
        // Native fetch requires the Window/Worker receiver in some browsers.
        const response = await this.fetcher.call(globalThis, url, {...init, headers, cache: 'no-store', ...(this.anonymous ? {credentials: 'omit' as const} : {})});
        if (!response.ok) {
            if (response.status === 401 && !this.anonymous) this.unauthorized(token);
            const body = await response.json().catch(() => undefined) as {error?: {message?: string; errors?: {reason?: string}[]}} | undefined;
            const limited = body?.error?.errors?.some(error => /limit|quota/i.test(error.reason ?? ''));
            throw new StorageError(limited ? 429 : response.status, response.status === 401 && !this.anonymous
                ? 'Сессия Google истекла. Подключитесь снова; черновик сохранён.'
                : body?.error?.message ?? `Google Drive: HTTP ${response.status}`);
        }
        return response;
    }

    url(path: string, parameters: Record<string, string> = {}, upload = false, version: 'v2' | 'v3' = 'v3') {
        const url = new URL(path, (upload ? UPLOAD : API) + version + '/');
        for (const [key, value] of Object.entries(parameters)) url.searchParams.set(key, value);
        return url;
    }

    async metadata(id: string): Promise<{file: DriveFile; etag: string | null}> {
        if (this.anonymous) {
            const response = await this.request(this.url('files/' + encodeURIComponent(id), {fields: FIELDS, supportsAllDrives: 'true'}));
            return {file: this.rememberKey(await response.json() as DriveFile), etag: null};
        }
        // v3 omits file ETags. v2 exposes them in JSON, including across CORS,
        // and supports atomic If-Match updates with the corresponding v2 ETag.
        const response = await this.request(this.url('files/' + encodeURIComponent(id), {fields: VERSIONED_FIELDS, supportsAllDrives: 'true'}, false, 'v2'));
        const file = await response.json() as VersionedDriveFile;
        return {file: this.rememberKey({
            id: file.id, name: file.title, mimeType: file.mimeType, version: file.version, size: file.fileSize,
            parents: file.parents?.map(parent => parent.id), trashed: file.labels?.trashed, capabilities: file.capabilities, resourceKey: file.resourceKey,
        }), etag: file.etag ?? null};
    }

    async files(query: string, resourceIds: readonly string[] = []): Promise<DriveFile[]> {
        const files: DriveFile[] = [];
        let pageToken = '';
        do {
            const response = await this.request(this.url('files', {
                q: query + ' and trashed=false', fields: `nextPageToken,files(${FIELDS})`,
                pageSize: '1000', supportsAllDrives: 'true', includeItemsFromAllDrives: 'true',
                ...(pageToken ? {pageToken} : {}),
            }), {}, resourceIds);
            const page = await response.json() as {files: DriveFile[]; nextPageToken?: string};
            files.push(...page.files.map(file => this.rememberKey(file)));
            pageToken = page.nextPageToken ?? '';
        } while (pageToken);
        return files;
    }

    children(id: string) { return this.files(`'${quote(id)}' in parents`, [id]); }
    folders(id = 'root', shared = false) {
        return this.files(`mimeType='${FOLDER}' and ${shared ? 'sharedWithMe' : `'${quote(id)}' in parents`}`, shared ? [] : [id]);
    }
}

/** Names are logical paths; Drive IDs bind versions to specific physical files. */
export class DriveFileStore implements FileStore {
    readonly refreshIntervalMs = 30_000;
    private listings = new Map<string, DriveFile[]>();
    private downloads = new Map<string, {generation?: string; resource: FileResource}>();
    readonly readOnly: boolean;
    readonly anonymous: boolean;

    private constructor(private client: DriveClient, readonly root: DriveFile) {
        this.anonymous = client.anonymous;
        this.readOnly = this.anonymous || (root.capabilities?.canEdit === false && root.capabilities?.canAddChildren === false);
    }

    static async open(client: DriveClient, id: string): Promise<DriveFileStore> {
        const {file} = await client.metadata(id);
        if (file.mimeType !== FOLDER || file.trashed) throw new StorageError(400, 'Выберите папку Google Drive');
        return new DriveFileStore(client, file);
    }

    private async children(folder: DriveFile, fresh = false) {
        if (fresh || !this.listings.has(folder.id)) this.listings.set(folder.id, await this.client.children(folder.id));
        return this.listings.get(folder.id)!;
    }

    private async resolve(path: string, fresh = false): Promise<DriveFile> {
        validatePath(path, true);
        let file = this.root;
        for (const name of path ? path.split('/') : []) {
            if (file.mimeType !== FOLDER) throw new StorageError(404, 'Папка не найдена');
            const matches = (await this.children(file, fresh)).filter(child => child.name === name);
            if (matches.length > 1) throw new StorageError(409, `В Google Drive несколько объектов с именем «${name}». Переименуйте дубликаты.`);
            if (!matches[0]) throw new StorageError(404, 'Файл не найден');
            file = matches[0];
        }
        return file;
    }

    async list(directory: string): Promise<Directory> {
        if (!directory) this.listings.clear();
        const folder = await this.resolve(directory);
        if (folder.mimeType !== FOLDER) throw new StorageError(404, 'Папка не найдена');
        const entries: Directory['entries'] = [];
        const names = new Set<string>();
        for (const file of await this.children(folder, true)) {
            // Shortcuts and native Google documents are not ordinary local files.
            if (file.mimeType.startsWith('application/vnd.google-apps.') && file.mimeType !== FOLDER) continue;
            try { validatePath(file.name); } catch { continue; }
            if (file.name.includes('/')) continue;
            if (names.has(file.name)) throw new StorageError(409, `В папке несколько объектов «${file.name}». Переименуйте дубликаты в Google Drive.`);
            names.add(file.name);
            entries.push({name: file.name, path: directory ? directory + '/' + file.name : file.name, kind: file.mimeType === FOLDER ? 'directory' : 'file'});
        }
        return {name: this.root.name, id: folder.id, entries};
    }

    async ensureDirectory(path: string): Promise<void> {
        validatePath(path);
        if (this.readOnly) throw new StorageError(403, 'Папка Google Drive доступна только для чтения');
        const parent = await this.resolve(directoryOf(path), true);
        const name = path.split('/').at(-1)!;
        const matches = async () => (await this.children(parent, true)).filter(file => file.name === name);
        let found = await matches();
        if (!found.length) {
            await this.client.request(this.client.url('files', {supportsAllDrives: 'true'}), {
                method: 'POST', headers: {'Content-Type': 'application/json'},
                body: JSON.stringify({name, parents: [parent.id], mimeType: FOLDER}),
            }, [parent.id]);
            // Drive allows concurrent creation of folders with identical names.
            found = await matches();
        }
        if (found.length !== 1 || found[0]!.mimeType !== FOLDER) {
            throw new StorageError(409, `Не удалось однозначно выбрать папку «${name}» в Google Drive`);
        }
    }

    async read(path: string, options: ReadOptions = {}): Promise<FileResource> {
        validatePath(path);
        if (options.within !== undefined) {
            validatePath(options.within);
            if (!path.startsWith(options.within + '/')) throw new StorageError(403, 'Файл находится за пределами папки карточки');
        }
        const file = await this.resolve(path, options.fresh);
        if (file.mimeType === FOLDER || file.mimeType.startsWith('application/vnd.google-apps.')) throw new StorageError(415, 'Ожидался обычный файл');
        const cached = this.downloads.get(file.id);
        if (!options.fresh && cached && file.version && cached.generation === file.version) {
            options.onProgress?.({loaded: cached.resource.blob.size, total: cached.resource.blob.size});
            return cached.resource;
        }
        const {file: current, etag} = await this.client.metadata(file.id);
        if (current.trashed || current.name !== file.name) throw new StorageError(404, 'Файл перемещён или удалён');
        // Anonymous files.get can omit parents even though files.list includes
        // the file. Verify membership with a fresh scoped list in that case.
        const hiddenParents = this.anonymous && current.parents === undefined;
        const parent = await this.resolve(directoryOf(path), hiddenParents);
        let inParent = current.parents?.includes(parent.id) ?? false;
        if (hiddenParents) {
            const matches = (await this.children(parent, true)).filter(child => child.name === file.name);
            inParent = matches.length === 1 && matches[0]!.id === current.id;
        }
        if (!inParent) throw new StorageError(404, 'Файл перемещён или удалён');
        const response = await this.client.request(this.client.url('files/' + encodeURIComponent(file.id), {alt: 'media', supportsAllDrives: 'true'}));
        const size = Number(current.size ?? file.size);
        const onProgress = options.onProgress ? (progress: {loaded: number; total?: number}) => options.onProgress!({...progress, total: progress.total ?? (Number.isFinite(size) && size > 0 ? size : undefined)}) : undefined;
        const resource = {blob: await responseBlob(response, onProgress), version: JSON.stringify({id: current.id, generation: current.version, etag})};
        this.downloads.set(file.id, {generation: current.version, resource});
        return resource;
    }

    async write(path: string, content: string, version: string | null): Promise<FileResource> {
        return this.save(path, content, version, 'text/markdown');
    }

    async writeBlob(path: string, content: Blob, version: string | null): Promise<FileResource> {
        return this.save(path, content, version, content.type || 'application/octet-stream');
    }

    private async save(path: string, content: string | Blob, version: string | null, mimeType: string): Promise<FileResource> {
        validatePath(path);
        if (this.readOnly) throw new StorageError(403, 'Папка Google Drive доступна только для чтения');
        const parent = await this.resolve(directoryOf(path), true);
        const name = path.split('/').at(-1)!;
        const matches = (await this.children(parent, true)).filter(file => file.name === name);
        if (matches.length > 1) throw new StorageError(409, `В папке несколько файлов «${name}»`);
        if (version === null) {
            if (matches.length) throw new StorageError(412, 'Файл уже создан другим редактором');
            const boundary = 'smdn-' + crypto.randomUUID();
            const prefix = `--${boundary}\r\nContent-Type: application/json; charset=utf-8\r\n\r\n${JSON.stringify({name, parents: [parent.id], mimeType})}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`, suffix = `\r\n--${boundary}--`;
            const body = typeof content === 'string' ? prefix + content + suffix : new Blob([prefix, content, suffix]);
            const response = await this.client.request(this.client.url('files', {uploadType: 'multipart', supportsAllDrives: 'true'}, true), {
                method: 'POST', headers: {'Content-Type': `multipart/related; boundary=${boundary}`}, body,
            });
            const created = await response.json() as {id: string};
            const files = (await this.children(parent, true)).filter(file => file.name === name);
            if (files.length !== 1 || files[0]!.id !== created.id) {
                throw new StorageError(409, 'Файл создан, но в папке обнаружено совпадение имён. Переименуйте дубликаты в Google Drive.');
            }
        } else {
            let expected: {id: string; generation?: string; etag?: string};
            try { expected = JSON.parse(version); } catch { throw new StorageError(412, 'Некорректная версия файла'); }
            if (!expected || typeof expected.id !== 'string') throw new StorageError(412, 'Некорректная версия файла');
            if (!matches[0] || matches[0].id !== expected.id) throw new StorageError(412, 'Файл удалён или заменён другим редактором');
            const {file, etag} = await this.client.metadata(expected.id);
            if (file.trashed || file.name !== name || !file.parents?.includes(parent.id)
                || file.version !== expected.generation || etag !== expected.etag) throw new StorageError(412, 'Файл изменён извне');
            // Do not silently downgrade an atomic save to a last-writer-wins write.
            if (!etag) throw new StorageError(409, 'Google Drive не предоставил версию для условного сохранения.');
            await this.client.request(this.client.url('files/' + encodeURIComponent(file.id), {uploadType: 'media', supportsAllDrives: 'true'}, true, 'v2'), {
                method: 'PUT', headers: {'Content-Type': mimeType, 'If-Match': etag}, body: content,
            });
            this.downloads.delete(file.id);
        }
        this.listings.delete(parent.id);
        await this.children(parent, true);
        return this.read(path);
    }
}

export function driveFolderLocation(value: string): {id: string; resourceKey?: string} {
    const trimmed = value.trim();
    if (/^[A-Za-z0-9_-]+$/.test(trimmed)) return {id: trimmed};
    try {
        const url = new URL(trimmed);
        if (url.protocol !== 'https:' || url.hostname !== 'drive.google.com') throw new Error();
        const id = url.pathname.match(/\/folders\/([A-Za-z0-9_-]+)/)?.[1];
        const resourceKey = url.searchParams.get('resourcekey');
        if (resourceKey && !/^[\w-]+$/.test(resourceKey)) throw new Error();
        if (id) return {id, ...(resourceKey ? {resourceKey} : {})};
    } catch { /* Report a clear folder URL error below. */ }
    throw new Error('Вставьте ссылку на папку Google Drive или её ID');
}

export function driveFolderId(value: string): string { return driveFolderLocation(value).id; }
