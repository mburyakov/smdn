import {parseCardDocument, resolveUseCards, type Card, type CardDocument, type ParsedCardDocument} from './cards.js';
import {directoryOf, validatePath} from './paths.js';
import {StorageError, type FileStore} from './storage.js';

export interface Snapshot {
    workspace: string;
    file: string;
    files: string[];
    revision?: string;
    updatedAt?: string;
    cards: Card[];
    documentHtml: string;
    source: string | null;
    sourceRevision: string | null;
    error?: string;
}

interface DocumentState {snapshot: Snapshot; parsed?: ParsedCardDocument; document?: CardDocument}

export class SaveConflict extends Error {
    constructor(public snapshot: Snapshot) {
        super('Файл изменён извне. Черновик сохранён в редакторе; загрузите версию с диска, чтобы продолжить.');
    }
}

/** Browser model. Any storage implementing FileStore can supply the workspace. */
export class Workspace {
    private documents = new Map<string, DocumentState>();
    private files: string[] = [];
    private name = '';
    private operation: Promise<unknown> = Promise.resolve();

    constructor(private store: FileStore) {}

    private serialize<T>(task: () => Promise<T>): Promise<T> {
        const result = this.operation.then(task);
        this.operation = result.catch(() => {});
        return result;
    }

    private state(file: string): DocumentState {
        validatePath(file);
        if (!/\.md$/i.test(file)) throw new Error('Ожидался Markdown-файл');
        let state = this.documents.get(file);
        if (!state) {
            state = {snapshot: {workspace: this.name, file, files: this.files, cards: [], documentHtml: '', source: null, sourceRevision: null}};
            this.documents.set(file, state);
        }
        return state;
    }

    snapshot(file: string): Snapshot {
        return {...this.state(file).snapshot, workspace: this.name, files: [...this.files]};
    }

    private names() {
        return new Map([...this.documents].flatMap(([file, state]) => state.parsed ? [[file, state.parsed.names] as const] : []));
    }

    private targets() {
        return new Map([...this.documents].flatMap(([file, state]) => state.document ? [[file, state.document] as const] : []));
    }

    private async scan(directory: string, ancestors: ReadonlySet<string>): Promise<string[]> {
        const listing = await this.store.list(directory);
        if (!directory) this.name = listing.name;
        if (ancestors.has(listing.id)) return [];
        const visited = new Set([...ancestors, listing.id]);
        const nested = await Promise.all(listing.entries.map(async entry => {
            validatePath(entry.path);
            if (directoryOf(entry.path) !== directory) throw new Error('Хранилище вернуло путь за пределами папки');
            return entry.kind === 'directory' ? this.scan(entry.path, visited) : /\.md$/i.test(entry.path) ? [entry.path] : [];
        }));
        return nested.flat();
    }

    private async refreshFiles(file?: string): Promise<Snapshot> {
        const next = (await this.scan('', new Set())).sort();
        const selected = file ?? (next.includes('index.md') ? 'index.md' : next.includes('cards.md') ? 'cards.md' : next[0] ?? 'cards.md');
        this.state(selected);
        const paths = [...new Set([...next, ...this.documents.keys()])];
        // Fetch first, then update the model as one operation. A network failure
        // must not replace good documents with a partially fetched workspace.
        const resources = await Promise.all(paths.map(async path => {
            try {
                const resource = await this.store.read(path);
                return {path, source: await resource.blob.text(), version: resource.version};
            } catch (error) {
                if (!(error instanceof StorageError) || ![403, 404].includes(error.status)) throw error;
                return {path, error: `Не удалось прочитать ${path}: ${error.message}`};
            }
        }));
        this.files = next;
        let changed = false;
        for (const resource of resources) {
            const state = this.state(resource.path);
            if ('error' in resource) {
                if (state.snapshot.error === resource.error) continue;
                state.parsed = state.document = undefined;
                state.snapshot = {...state.snapshot, source: null, sourceRevision: null, error: resource.error};
            } else {
                if (state.snapshot.source === resource.source && state.snapshot.sourceRevision === resource.version) continue;
                state.snapshot = {...state.snapshot, source: resource.source, sourceRevision: resource.version, error: undefined};
                try { state.parsed = parseCardDocument(resource.source, resource.path); }
                catch (error) {
                    state.parsed = state.document = undefined;
                    state.snapshot.error = (error as Error).message;
                }
            }
            changed = true;
        }
        if (!changed) return this.snapshot(selected);
        // Explicit file references can cross directories. Refresh every parsed
        // document against one complete index before attaching use inspectors.
        const names = this.names();
        for (const state of this.documents.values()) {
            if (state.parsed) state.document = state.parsed.render(names);
        }
        const targets = this.targets();
        for (const [path, state] of this.documents) {
            if (!state.document) continue;
            const document = resolveUseCards(state.document, path, targets);
            if (state.snapshot.revision !== state.snapshot.sourceRevision || document.html !== state.snapshot.documentHtml
                || JSON.stringify(document.cards) !== JSON.stringify(state.snapshot.cards)) {
                state.snapshot = {...state.snapshot, revision: state.snapshot.sourceRevision!, updatedAt: new Date().toISOString(), cards: document.cards, documentHtml: document.html};
            }
        }
        return this.snapshot(selected);
    }

    refresh(file?: string): Promise<Snapshot> {
        return this.serialize(() => this.refreshFiles(file));
    }

    preview(file: string, source: string): Pick<Snapshot, 'revision' | 'cards' | 'documentHtml'> {
        this.state(file);
        const draft = parseCardDocument(source, file).render(this.names());
        const targets = this.targets();
        targets.set(file, draft);
        const document = resolveUseCards(draft, file, targets);
        return {revision: 'draft', cards: document.cards, documentHtml: document.html};
    }

    save(file: string, source: string, version: string | null): Promise<Snapshot> {
        this.state(file);
        return this.serialize(async () => {
            try { await this.store.write(file, source, version); }
            catch (error) {
                if (error instanceof StorageError && error.status === 412) throw new SaveConflict(await this.refreshFiles(file));
                throw error;
            }
            return this.refreshFiles(file);
        });
    }
}
