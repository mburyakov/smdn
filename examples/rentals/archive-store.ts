import {StorageError, type FileStore, type FileResource, type Directory, type ReadOptions} from '../cards/storage.js';
import {validatePath} from '../cards/paths.js';
import {archiveName, contentVersion, decodeArchive, encodeArchive} from './archive-format.js';
import type {ProgressReporter} from './progress.js';

/** Load the generated ZIP once; media outside it still use the original store. */
export class ArchiveFileStore implements FileStore {
    private files: Record<string, Uint8Array> | undefined;
    private versions: Record<string, string> = Object.create(null);
    private archiveVersion = '';
    private name = '';
    private id = '';
    private archivePresent = false;
    private resources = new Map<string, FileResource>();
    readonly individualFiles: FileStore;
    constructor(readonly source: FileStore, private report?: ProgressReporter) {
        const archive = this;
        // A standalone document needs file names and its own bytes, without downloading the ZIP.
        this.individualFiles = {
            get readOnly() {return archive.readOnly;},
            list: async directory => {
                validatePath(directory, true);
                const listing = await source.list(directory);
                if (!directory) this.archivePresent = listing.entries.some(entry => entry.path === archiveName && entry.kind === 'file');
                return listing;
            },
            read: (path, options) => source.read(path, options),
            write: (path, content, version) => this.save(path, content, version, true),
        };
    }
    get readOnly() {return !!this.source.readOnly || (this.archivePresent || !!this.files) && !this.source.writeBlob;}

    async list(directory: string): Promise<Directory> {
        validatePath(directory, true);
        if (!directory) {
            this.report?.({phase: 'listing'});
            const root = await this.source.list('');
            this.name = root.name; this.id = root.id;
            this.archivePresent = root.entries.some(entry => entry.path === archiveName && entry.kind === 'file');
            if (!this.archivePresent) {
                this.files = undefined; this.archiveVersion = ''; this.resources.clear();
                return root;
            }
            const archive = await this.source.read(archiveName, this.report ? {onProgress: ({loaded, total}) => this.report?.({phase: 'download', completed: loaded, total})} : {});
            if (archive.version !== this.archiveVersion) {
                const next = await decodeArchive(new Uint8Array(await archive.blob.arrayBuffer()), this.report);
                this.files = next.files; this.versions = next.versions; this.archiveVersion = archive.version;
                this.resources.clear();
            }
        }
        if (!this.files) return this.source.list(directory);
        const prefix = directory ? directory + '/' : '', entries = new Map<string, Directory['entries'][number]>();
        for (const path of Object.keys(this.files)) {
            if (!path.startsWith(prefix)) continue;
            const rest = path.slice(prefix.length), name = rest.split('/')[0]!;
            entries.set(name, {name, path: prefix + name, kind: rest.includes('/') ? 'directory' : 'file'});
        }
        if (directory && !entries.size) throw new StorageError(404, 'Папка не найдена в ZIP');
        return {name: this.name, id: 'zip:' + this.id + ':' + directory, entries: [...entries.values()]};
    }

    async read(path: string, options: ReadOptions = {}): Promise<FileResource> {
        validatePath(path);
        if (options.within !== undefined) {
            validatePath(options.within);
            if (!path.startsWith(options.within + '/')) throw new StorageError(403, 'Файл находится за пределами папки карточки');
        }
        if (!this.files || !Object.hasOwn(this.files, path)) return this.source.read(path, options);
        if (!this.resources.has(path)) {
            const type = /\.(?:json|geojson)$/.test(path) ? 'application/json' : /\.(?:md|txt|csv|ya?ml)$/.test(path) ? 'text/plain' : 'application/octet-stream';
            this.resources.set(path, {blob: new Blob([new Uint8Array(this.files[path]!)], {type}), version: this.versions[path]!});
        }
        return this.resources.get(path)!;
    }

    async write(path: string, content: string, version: string | null): Promise<FileResource> {
        return this.save(path, content, version);
    }

    private async save(path: string, content: string, version: string | null, individual = false): Promise<FileResource> {
        validatePath(path);
        if (this.source.readOnly) throw new StorageError(405, 'Хранилище доступно только для чтения');
        if (path.endsWith('/history.md') || path === 'history.md') return this.source.write(path, content, version);
        // Saving an individually opened file still synchronizes the shared snapshot.
        if (individual) await this.list('');
        if (!this.files) return this.source.write(path, content, version);
        if (!this.source.writeBlob) throw new StorageError(405, 'Хранилище не поддерживает сохранение ZIP');
        // Check both the current snapshot and the readable source before any write.
        if (!individual) await this.list('');
        if (!this.files) throw new StorageError(412, 'ZIP изменён извне');
        const original = await this.source.read(path).catch(error => {if (error instanceof StorageError && error.status === 404) return undefined; throw error;});
        if ((individual ? original?.version ?? null : this.versions[path] ?? null) !== version) throw new StorageError(412, 'Файл изменён извне');
        if (original && await contentVersion(new Uint8Array(await original.blob.arrayBuffer())) !== (this.versions[path] ?? null) || !original && this.versions[path] != null) throw new StorageError(412, 'Исходный файл изменён извне. Обновите ZIP служебным скриптом.');
        const data = new TextEncoder().encode(content), files = {...this.files, [path]: data};
        const versions = {...this.versions, [path]: await contentVersion(data)};
        const zip = new Blob([new Uint8Array(encodeArchive(files, versions))], {type: 'application/zip'});
        const saved = await this.source.write(path, content, original?.version ?? null);
        let archive: FileResource;
        try {archive = await this.source.writeBlob(archiveName, zip, this.archiveVersion);}
        catch (error) {
            if (original) {
                try {await this.source.write(path, await original.blob.text(), saved.version);}
                catch {throw new StorageError(409, 'ZIP не сохранён, исходный файл также изменён другим редактором. Черновик сохранён в редакторе; требуется сверка с исходным файлом.');}
            }
            throw error;
        }
        this.files = files; this.versions = versions; this.archiveVersion = archive.version; this.resources.delete(path);
        return individual ? saved : this.read(path);
    }
}
