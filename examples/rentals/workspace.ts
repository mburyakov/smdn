import {StorageError, type FileStore} from '../cards/storage.js';
import {validatePath} from '../cards/paths.js';
import {cardUrl, pathUrl} from '../cards/address.js';
import {parseRental, buildCatalogue, type Rental, isRentalFile} from './model.js';
import {parseDocument, type DocumentCard, type RentalDocument} from './documents.js';
import {cardProperties, importantNotes} from './profile.js';
import {readCriteria} from './queries.js';
import {yieldForProgress, type ProgressReporter} from './progress.js';
import {correspondenceReferences, conversationSummary, isMessagesFile, type ConversationSummary} from './conversations.js';

interface State {source: string; version: string; index?: RentalDocument; document?: RentalDocument; previews?: Map<string, DocumentCard>; rental?: Rental; error?: string}
const isRental = isRentalFile;

/** Like cards: select a Markdown document; its authored content defines the view. */
export class RentalWorkspace {
    private documents = new Map<string, State>();
    private operation: Promise<unknown> = Promise.resolve();
    private currentFile = 'index.md';
    constructor(public readonly store: FileStore, private report?: ProgressReporter, private individualStore: FileStore = store) {}

    private async scan(directory = '', ancestors: ReadonlySet<string> = new Set(), store = this.store): Promise<{name: string; files: string[]}> {
        const listing = await store.list(directory);
        if (ancestors.has(listing.id)) return {name: listing.name, files: []};
        const visited = new Set([...ancestors, listing.id]);
        const files = (await Promise.all(listing.entries.map(async entry => {
            validatePath(entry.path);
            if (entry.name.startsWith('.') || ['legacy','updates'].includes(entry.name)) return [];
            if (entry.kind === 'file') return entry.path.endsWith('.md') && entry.name !== 'history.md' ? [entry.path] : [];
            if (/^(listings|buildings|sources|communications)\/[^/]+$/.test(entry.path)) {
                if (listing.entries.some(e=>e.kind==='file'&&e.path===entry.path+'.md')) return [];
                const owned = await store.list(entry.path), name = entry.path.startsWith('communications/') ? 'messages.md' : 'index.md';
                return owned.entries.filter(e=>e.kind==='file'&&e.name===name).map(e=>e.path);
            }
            // Media owned by a card are attachments, not additional workspace documents.
            if (/^(listings|locations|buildings|sources|communications)\/[^/]+/.test(entry.path)) return [];
            return (await this.scan(entry.path, visited, store)).files;
        }))).flat();
        return {name: listing.name, files};
    }

    private async refreshConversation(file: string) {
        this.report?.({phase: 'listing'});
        const [root, resource] = await Promise.all([this.scan('', new Set(), this.individualStore), this.individualStore.read(file)]);
        this.report?.({phase: 'documents', completed: 1, total: 1, detail: file});
        if (this.report) await yieldForProgress();
        const source = await resource.blob.text(), previous = this.documents.get(file);
        let document: RentalDocument, error: string | undefined;
        if (previous?.version === resource.version && previous.document) {
            document = previous.document; error = previous.error;
        } else {
            try {document = parseDocument(source, file);}
            catch (reason) {
                const lastValid = previous?.document ?? previous?.index;
                if (!lastValid) throw reason;
                document = parseDocument(lastValid.source, file);
                error = `${file}: ${(reason as Error).message} (показана последняя корректная версия)`;
            }
        }
        this.documents.set(file, {source, version: resource.version, document, index: document, error});
        this.currentFile = file;
        this.report?.({phase: 'render', detail: file});
        return {name: root.name, file, files: [...new Set([...root.files, file])].sort(), source, sourceRevision: resource.version,
            title: document.title, kind: document.kind, html: document.html, cards: [], units: [],
            revision: file + ':' + resource.version, warnings: error ? [error] : []};
    }

    refresh(file = this.currentFile) {
        const task = this.operation.then(async () => {
            validatePath(file);
            if (isMessagesFile(file)) return this.refreshConversation(file);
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
            const zones = await this.store.read('zones.geojson').then(async resource=>JSON.parse(await resource.blob.text())).catch(()=>undefined);
            const criteria = readCriteria(next.get('rules.md')?.source ?? '');
            const catalogue = buildCatalogue([...next.values()].flatMap(state => state.rental ? [state.rental] : []), new Date(), {includeHidden: true, preserveOrder: true, zones, criteria});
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
            const presentations = new Map<string, NonNullable<ReturnType<typeof buildCatalogue>['units'][number]>>();
            const properties = new Map<string, ReturnType<typeof cardProperties>>();
            const renderRental = (r: Rental) => {const state=next.get(r.file)!;state.document??=parseDocument(r.source,r.file,r);return state.document.cards[0]!.html;};
            const present = (unit: ReturnType<typeof buildCatalogue>['units'][number] | undefined) => {
                if (!unit || unit.format !== 'markdown') return unit;
                if (!presentations.has(unit.id)) {
                    const primary = [...next.values()].find(s=>s.rental?.id===unit.primary_listing_id&&s.rental.type==='listing')!.rental!;
                    const messageFiles: ConversationSummary[] = [];
                    for (const ref of correspondenceReferences(primary.source, primary.file)) {
                        const state = next.get(ref.file);
                        const conversation = state?.index?.conversation ?? state?.document?.conversation;
                        if (conversation) messageFiles.push(conversationSummary(conversation, ref.file));
                        else warnings.push(`${primary.file}: переписка ${ref.file} не найдена или некорректна`);
                    }
                    presentations.set(unit.id,{...unit,body_html:renderRental(primary),message_files:messageFiles,important_notes:importantNotes(cardProperties(primary))});
                }
                return presentations.get(unit.id)!;
            };
            const cards = selected.document.cards.map(card => {
                const target = card.targetFile ? next.get(card.targetFile) : selected;
                const identity = card.targetIdentity ?? card.identity ?? target?.rental?.id;
                const preview = card.use && target && target.rental?.type !== 'listing'
                    ? targetCard(card.targetFile ?? file, target, identity) : undefined;
                const missing = card.use && (!target || (target.rental ? target.rental.id !== identity : !preview));
                const relations = card.use && target?.rental ? target.rental.relations.map(relation => ({...relation,
                    targetUrl: cardUrl(relation.file ?? `${relation.type === 'location' ? 'locations' : 'listings'}/${relation.target}.md`, relation.target),
                })) : preview?.relations ?? card.relations;
                if(target?.rental&&!properties.has(target.rental.file))properties.set(target.rental.file,cardProperties(target.rental));
                return {...card, ...(missing ? {use: {...card.use!, error: 'Целевая карточка не найдена'}} : {}),
                    properties: card.historical?cardProperties({source:card.text,file}):target?.rental?properties.get(target.rental.file):cardProperties({source:preview?.text??card.text,file:card.targetFile??file}),
                    relations,
                    unit: !card.historical && identity && target?.rental?.type === 'listing' ? present(units.get(identity)) : undefined,
                    targetHtml: card.use ? target?.rental?.type==='listing'?renderRental(target.rental):preview?.html : card.html,
                    incoming: identity && !card.historical ? incoming.get((card.targetFile ?? file) + '\0' + identity) ?? [] : [],
                };
            });
            this.documents = next;
            this.currentFile = file;
            const revision = [...next].sort(([a], [b]) => a.localeCompare(b)).map(([path, state]) => path + ':' + state.version).join('\n');
            return {name: root.name, file, files: root.files.sort(), source: selected.source, sourceRevision: selected.version,
                title: selected.document.title, kind: selected.document.kind, html: selected.document.html, cards, revision,
                warnings: [...warnings, ...catalogue.warnings], units: cards.flatMap(card => card.unit ? [card.unit] : [])};
        });
        this.operation = task.catch(() => {});
        return task;
    }

    async read(file: string) {
        const resource = await (isMessagesFile(file) ? this.individualStore : this.store).read(file);
        return {source: await resource.blob.text(), version: resource.version};
    }

    async save(file: string, source: string, version: string) {
        if (this.store.readOnly) throw new StorageError(405, 'Хранилище доступно только для чтения');
        const rental = isRental(file) ? parseRental(source, file, {render: false}) : undefined;
        parseDocument(source, file, rental);
        if (rental?.format === 'markdown') {
            const candidates = [...this.documents].filter(([path]) => path !== file).flatMap(([,state]) => state.rental ? [state.rental] : []);
            const candidate = buildCatalogue([...candidates,rental]);
            const invalid = candidate.warnings.filter(warning => /нет карточки|duplicate|Цель|не найден/.test(warning));
            if (invalid.length) throw new Error(invalid.join('\n'));
        }
        await (isMessagesFile(file) ? this.individualStore : this.store).write(file, source, version);
        return this.refresh();
    }
}
