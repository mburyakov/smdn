import {interpretAnnotations, plainText, SmdnError} from '../ann/index.js';
import type {Annotation} from '../ann/index.js';
import type {MarkdownBlock, MarkdownContainer, MarkdownContentBlock, MarkdownDocument, MarkdownInline, MarkdownListItem} from '../markdown/index.js';
import type {Catalog, CatalogNode, CatalogSection, Profile, Value} from './types.js';

export function defineProfile(profile: Profile): Profile { return profile; }

export function interpretCatalog(document: MarkdownDocument, options: {profile?: Profile} = {}): Catalog {
    const {profile} = options;
    const markdown = interpretAnnotations(document);
    const roots: CatalogNode[] = [];
    const nodes: CatalogNode[] = [];
    const byLink = new Map(markdown.annotations.map(annotation => [annotation.link, annotation]));
    const collect = (inline: readonly MarkdownInline[], annotations: Annotation[]) => {
        for (const item of inline) {
            if (item.type === 'link') {
                const annotation = byLink.get(item);
                if (annotation) annotations.push(annotation);
            }
            if ('inline' in item) collect(item.inline, annotations);
        }
    };
    let listId = 0;
    const quoted = (blocks: readonly MarkdownBlock[]) => {
        for (const block of blocks) {
            if (block.type === 'list') listId++;
            if ('children' in block) quoted(block.children);
        }
    };
    const attach = (node: CatalogNode, parent?: CatalogNode) => {
        (parent ? parent.children : roots).push(node);
        nodes.push(node);
    };
    const visit = (blocks: readonly MarkdownBlock[], parent?: CatalogNode, sections = false) => {
        const ancestors: CatalogSection[] = [];
        let initial = false;
        for (const block of blocks) {
            if (sections && block.type === 'heading') {
                const level = block.level;
                if (!Number.isInteger(level) || level < 1 || level > 6) {
                    markdown.diagnostics.push({code: 'cat.heading', message: 'У заголовка должен быть уровень от 1 до 6', position: block.position});
                    continue;
                }
                while (ancestors.length && ancestors.at(-1)!.level >= level) ancestors.pop();
                const node: CatalogSection = {
                    type: 'section', key: `n${nodes.length}`, level, heading: block, header: block,
                    ...(block.position ? {position: {...block.position}} : {}),
                    description: [], annotations: [], declared: [], properties: Object.create(null) as CatalogNode['properties'],
                    provenance: Object.create(null) as CatalogNode['provenance'], children: [],
                };
                collect(block.inline, node.annotations);
                attach(node, ancestors.at(-1) ?? parent);
                ancestors.push(node);
                initial = true;
            } else {
                const owner = ancestors.at(-1) ?? parent;
                if (ancestors.length) {
                    if (initial && block.type === 'paragraph') collect(block.inline, ancestors.at(-1)!.annotations);
                    if ('md' in block) ancestors.at(-1)!.description.push(block);
                }
                initial = false;
                if (block.type === 'list') {
                    const list = listId++;
                    for (const item of block.children) addItem(item, list, owner);
                } else if (block.type === 'blockquote') quoted(block.children);
                else if ('children' in block) visit(block.children, owner);
            }
            if (block.position) for (const section of ancestors) {
                if (section.position) section.position.end = block.position.end;
            }
        }
    };
    const addItem = (item: MarkdownListItem, list: number, parent?: CatalogNode) => {
        const first = item.children[0];
        const header = first?.type === 'paragraph' ? first : undefined;
        const node: CatalogNode = {
            type: 'item', key: `n${nodes.length}`, marker: {...item.marker},
            list, item, ...(item.position ? {position: item.position} : {}),
            header,
            description: item.children.filter((block): block is MarkdownContentBlock | MarkdownContainer =>
                block.type !== 'list' && block.type !== 'item' && block !== header),
            annotations: [], declared: [], properties: Object.create(null) as CatalogNode['properties'],
            provenance: Object.create(null) as CatalogNode['provenance'], children: [],
        };
        if (header) collect(header.inline, node.annotations);
        attach(node, parent);
        visit(item.children, node);
    };
    // Application-specific transparent containers must not interrupt section scope.
    const sectionBlocks = (blocks: readonly MarkdownBlock[]): MarkdownBlock[] => blocks.flatMap(block =>
        block.type === 'container' ? sectionBlocks(block.children) : [block]);
    visit(sectionBlocks(document.blocks), undefined, true);
    const catalog: Catalog = {...markdown, roots, nodes, profile};
    if (profile) {
        applyProfile(catalog, profile);
        if (!catalog.diagnostics.length) {
            try { profile.validateCatalog?.(catalog); }
            catch (error) {
                if (error instanceof SmdnError) catalog.diagnostics.push(...error.diagnostics);
                else catalog.diagnostics.push({code: 'cat.profile', message: error instanceof Error ? error.message : String(error)});
            }
        }
    }
    return catalog;
}

function applyProfile(catalog: Catalog, profile: Profile): void {
    const order = new Map(catalog.annotations.map((annotation, index) => [annotation, index]));
    const report = (code: string, message: string, node: CatalogNode, annotation?: Annotation) =>
        catalog.diagnostics.push({code, message, position: annotation?.position ?? node.position});
    const known = (name: string) => Object.hasOwn(profile.properties, name);
    for (const node of catalog.nodes) {
        for (const annotation of node.annotations) {
            try {
                const expand = Object.hasOwn(profile.annotations ?? {}, annotation.name) ? profile.annotations![annotation.name] : undefined;
                if (!expand && !known(annotation.name)) {
                    report('cat.property', `Неизвестное свойство «${annotation.name}»`, node, annotation);
                    continue;
                }
                const read = profile.properties[annotation.name]?.read;
                const declarations = expand ? expand(annotation, node) : [{
                    name: annotation.name, value: read ? read(annotation) : plainText(annotation),
                }];
                for (const declaration of declarations) {
                    if (!known(declaration.name)) {
                        report('cat.property', `Неизвестное вычисленное свойство «${declaration.name}»`, node, annotation);
                    } else node.declared.push({...declaration, sourceKey: node.key, annotation});
                }
            } catch (error) {
                report('cat.value', error instanceof Error ? error.message : String(error), node, annotation);
            }
        }
    }
    const effective = new Map(catalog.nodes.map(node => [node, [...node.declared]]));
    const parents = new Map<CatalogNode, CatalogNode>();
    for (const parent of catalog.nodes) for (const child of parent.children) parents.set(child, parent);
    for (const node of catalog.nodes) {
        const parent = parents.get(node);
        if (!parent) continue;
        // A declaration is copied at most once to its direct parent. Copies are
        // never re-exported, so these rules cannot introduce dependency cycles.
        const names = new Set((profile.copyToParent ?? []).filter(rule => rule.when(node)).flatMap(rule => [...rule.properties]));
        effective.get(parent)!.push(...node.declared.filter(value => names.has(value.name)));
    }
    for (const node of catalog.nodes) {
        const declarations = effective.get(node)!.sort((a, b) => order.get(a.annotation)! - order.get(b.annotation)!);
        for (const declaration of declarations) {
            const {name, value, annotation} = declaration;
            const rule = profile.properties[name]!;
            if (!isValue(value) || (rule.validate && !rule.validate(value))) {
                report('cat.type', `Недопустимое значение «${name}»`, node, annotation);
                continue;
            }
            const sources = node.provenance[name] ??= [];
            if (!rule.multiple && sources.length) report('cat.duplicate', `Повтор одиночного свойства «${name}»`, node, annotation);
            sources.push(declaration);
            if (rule.multiple) {
                const values = node.properties[name] ??= [];
                (values as Value[]).push(value);
            } else node.properties[name] = value;
        }
    }
    for (const node of catalog.nodes) {
        const parent = parents.get(node);
        for (const [name, rule] of Object.entries(profile.inherit ?? {})) {
            if (!known(name) || profile.properties[name]!.multiple) {
                report('cat.inheritance', `Наследование требует одиночного свойства «${name}»`, node);
                continue;
            }
            const parentValue = parent?.properties[name] as Value | undefined;
            const own = node.properties[name] as Value | undefined;
            const value = rule.merge ? rule.merge(parentValue, own) : own ?? parentValue ?? rule.default;
            const resolved = value ?? rule.default;
            if (resolved !== undefined) {
                node.properties[name] = resolved;
                const ownSources = node.provenance[name] ?? [];
                const parentSources = parent?.provenance[name] ?? [];
                node.provenance[name] = rule.merge ? [...parentSources, ...ownSources]
                    : own !== undefined ? ownSources : [...parentSources];
            }
        }
    }
    for (const node of catalog.nodes) {
        for (const [name, rule] of Object.entries(profile.properties)) {
            if (node.properties[name] === undefined && rule.default !== undefined) {
                node.properties[name] = rule.multiple ? [rule.default] : rule.default;
                node.provenance[name] = [];
            }
        }
    }
    // Schema callbacks may inspect any descendant or another property, so the
    // entire tree must have its effective values before validation starts.
    for (const node of catalog.nodes) {
        const parent = parents.get(node);
        for (const [name, rule] of Object.entries(profile.properties)) {
            const value = node.properties[name];
            if (value === undefined && (typeof rule.required === 'function' ? rule.required(node) : rule.required)) {
                report('cat.required', `Обязательно свойство «${name}»`, node);
            } else if (value !== undefined) {
                if (Array.isArray(value) !== Boolean(rule.multiple)) {
                    report('cat.type', `Недопустимая форма итогового свойства «${name}»`, node);
                    continue;
                }
                for (const item of Array.isArray(value) ? value : [value]) {
                    if (!isValue(item) || (rule.validate && !rule.validate(item))) {
                        report('cat.type', `Недопустимое итоговое значение «${name}»`, node);
                    }
                }
            }
        }
        try { profile.validateNode?.(node, parent); }
        catch (error) { report('cat.structure', error instanceof Error ? error.message : String(error), node); }
    }
}

function isValue(value: unknown): value is Value {
    return typeof value === 'string' || typeof value === 'boolean'
        || (typeof value === 'number' && Number.isFinite(value));
}

export function stringValue(value: Value): value is string { return typeof value === 'string'; }
export function nonEmptyString(value: Value): value is string { return typeof value === 'string' && value.length > 0; }
