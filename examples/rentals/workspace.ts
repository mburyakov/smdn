import {StorageError, type FileStore} from '../cards/storage.js';
import {validatePath} from '../cards/paths.js';
import {cardUrl} from '../cards/address.js';
import {parseRental, buildCatalogue, type Rental} from './model.js';
import {parseDocument, type DocumentCard, type RentalDocument} from './documents.js';
import {yieldForProgress, type ProgressReporter} from './progress.js';

interface State {source: string; version: string; index?: RentalDocument; document?: RentalDocument; previews?: Map<string, DocumentCard>; rental?: Rental; error?: string}
const isRental = (path: string) => /^(listings|locations)\/[^/]+\.md$/.test(path);

/** Like cards: select a Markdown document; its authored content defines the view. */
export class RentalWorkspace {
    private documents = new Map<string, State>();
    private operation: Promise<unknown> = Promise.resolve();
    private currentFile = 'index.md';
    constructor(public readonly store: FileStore, private report?: ProgressReporter) {}

    private async scan(directory = '', ancestors: ReadonlySet<string> = new Set()): Promise<{name: string; files: string[]}> {
        const listing = await this.store.list(directory);
        if (ancestors.has(listing.id)) return {name: listing.name, files: []};
        const visited = new Set([...ancestors, listing.id]);
        const files = (await Promise.all(listing.entries.map(async entry => {
            validatePath(entry.path);
            if (entry.kind === 'file') return entry.path.endsWith('.md') ? [entry.path] : [];
            // Media owned by a card are attachments, not additional workspace documents.
            if (/^(listings|locations)\/[^/]+/.test(entry.path)) return [];
            return (await this.scan(entry.path, visited)).files;
        }))).flat();
        return {name: listing.name, files};
    }

    refresh(file = this.currentFile) {
        const task = this.operation.then(async () => {
            validatePath(file);
            const root = await this.scan();
            const paths = [...new Set([...root.files, file])];
            const next = new Map<string, State>();
            const warnings: string[] = [];
            let cursor = 0, completed = 0, lastYield = performance.now();
            const progress = async (path: string, force = false) => {
                if (!this.report) return;
                if (force || completed === paths.length || performance.now() - lastYield > 40) {
                    lastYield = performance.now();
                    this.report({phase: 'documents', completed, total: paths.length, detail: path});
                    await yieldForProgress();
                }
            };
            this.report?.({phase: 'documents', completed, total: paths.length});
            await Promise.all(Array.from({length: Math.min(6, paths.length)}, async () => {
                while (cursor < paths.length) {
                    const path = paths[cursor++]!;
                    const resource = await this.store.read(path);
                    const previous = this.documents.get(path);
                    if (previous?.version === resource.version) {
                        next.set(path, previous);
                        if (previous.error) warnings.push(previous.error);
                        completed++; await progress(path);
                        continue;
                    }
                    const source = await resource.blob.text();
                    await progress(path, source.length > 1_000_000);
                    try {
                        const rental = isRental(path) ? parseRental(source, path, {render: false}) : undefined;
                        next.set(path, {source, version: resource.version, rental,
                            index: rental ? undefined : parseDocument(source, path, undefined, {render: false}),
                            document: path === file ? parseDocument(source, path, rental) : undefined});
                    } catch (error) {
                        const message = `${path}: ${(error as Error).message}${previous ? ' (показана последняя корректная версия)' : ''}`;
                        warnings.push(message);
                        if (previous) next.set(path, {...previous, source, version: resource.version, error: message});
                    }
                    completed++; await progress(path);
                }
            }));
            this.report?.({phase: 'index'});
            if (this.report) await yieldForProgress();
            const catalogue = buildCatalogue([...next.values()].flatMap(state => state.rental ? [state.rental] : []), new Date(), {includeHidden: true, preserveOrder: true});
            const selected = next.get(file);
            if (!selected) throw new Error(`Не удалось открыть ${file}`);
            this.report?.({phase: 'render', detail: file});
            if (this.report) await yieldForProgress();
            selected.document ??= parseDocument(selected.rental?.source ?? selected.source, file, selected.rental);
            const targetCard = (path: string, state: State, identity: string | undefined) => {
                if (!identity) return;
                const opened = state.document?.cards.find(candidate => !candidate.use && !candidate.historical && candidate.identity === identity);
                if (opened) return opened;
                if (!state.previews?.has(identity) && !state.error) {
                    try {
                        const card = parseDocument(state.rental?.source ?? state.source, path, state.rental, {card: identity})
                            .cards.find(candidate => !candidate.use && !candidate.historical && candidate.identity === identity);
                        if (card) (state.previews ??= new Map()).set(identity, card);
                    }
                    catch (error) {
                        state.error = `${path}: ${(error as Error).message}`;
                        warnings.push(state.error);
                    }
                }
                return state.previews?.get(identity);
            };
            const units = new Map(catalogue.units.flatMap(unit => unit.all_listing_ids.map(id => [id, unit] as const)));
            const incoming = new Map<string, {type: string; label: string; target: string; file: string}[]>();
            for (const [path, state] of next) {
                const sources = state.rental ? [{identity: state.rental.id, relations: state.rental.relations}]
                    : (state.index?.cards ?? []).filter(card => card.identity).map(card => ({identity: card.identity!, relations: card.relations}));
                for (const source of sources) for (const relation of source.relations) {
                    if (relation.error) continue;
                    const targetPath = relation.targetUrl
                        ? decodeURIComponent(new URL(relation.targetUrl, 'https://workspace.invalid').pathname.slice(1))
                        : (relation as {file?: string}).file ?? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md`;
                    const key = targetPath + '\0' + relation.target;
                    if (!incoming.has(key)) incoming.set(key, []);
                    incoming.get(key)!.push({type: relation.type, label: source.identity, target: source.identity, file: path});
                }
            }
            const cards = selected.document.cards.map(card => {
                const target = card.targetFile ? next.get(card.targetFile) : selected;
                const identity = card.targetIdentity ?? card.identity ?? target?.rental?.id;
                const preview = card.use && target && target.rental?.type !== 'listing'
                    ? targetCard(card.targetFile ?? file, target, identity) : undefined;
                const missing = card.use && (!target || (target.rental ? target.rental.id !== identity : !preview));
                const relations = card.use && target?.rental ? target.rental.relations.map(relation => ({...relation,
                    targetUrl: cardUrl(relation.file ?? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md`, relation.target),
                })) : preview?.relations ?? card.relations;
                return {...card, ...(missing ? {use: {...card.use!, error: 'Целевая карточка не найдена'}} : {}),
                    relations,
                    unit: !card.historical && identity && target?.rental?.type === 'listing' ? units.get(identity) : undefined,
                    targetHtml: card.use ? preview?.html : card.html,
                    incoming: identity && !card.historical ? incoming.get((card.targetFile ?? file) + '\0' + identity) ?? [] : [],
                };
            });
            this.documents = next;
            this.currentFile = file;
            const revision = [...next].sort(([a], [b]) => a.localeCompare(b)).map(([path, state]) => path + ':' + state.version).join('\n');
            return {name: root.name, file, files: root.files.sort(), source: selected.source, sourceRevision: selected.version,
                title: selected.document.title, html: selected.document.html, cards, revision,
                warnings: [...warnings, ...catalogue.warnings], units: cards.flatMap(card => card.unit ? [card.unit] : [])};
        });
        this.operation = task.catch(() => {});
        return task;
    }

    async read(file: string) {
        const resource = await this.store.read(file);
        return {source: await resource.blob.text(), version: resource.version};
    }

    async save(file: string, source: string, version: string) {
        if (this.store.readOnly) throw new StorageError(405, 'Хранилище доступно только для чтения');
        const rental = isRental(file) ? parseRental(source, file, {render: false}) : undefined;
        parseDocument(source, file, rental);
        await this.store.write(file, source, version);
        return this.refresh();
    }
}
