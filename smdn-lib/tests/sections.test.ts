import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, propertyReferences} from '../src/ann/index.js';
import {interpretCatalog, projectCatalog} from '../src/cat/index.js';
import {parseCatalog, parseMarkdown, renderCatalog} from '../src/adapters/markdown-it/index.js';
import {createReferenceIndex} from '../src/ref/index.js';

const profile = {
    properties: {id: {}, category: {}, hidden: {}},
    references: propertyReferences(['id', 'category', 'hidden']),
    inherit: {category: {}},
};

const source = `Preamble.

- [before][id]

# First [first][id] [A][category]

Initial paragraph.

Description [ignored][category].

- [parent][id]

  ## Heading inside item [ignored][category]

  - [child][id]

### Subsection [sub][id]

[B][category]

- [other][id]
  - [override][id] [C][category]
    - [leaf][id]

### Sibling [sibling][id]

- [sibling-card][id]

# Last [last][id]

- [outside][id]`;

function freeze(value: unknown): void {
    if (!value || typeof value !== 'object') return;
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
}

test('sections join the CAT tree, inherit through subsections and lists, and end at sibling headings', () => {
    const document = parseMarkdown(source, {references: profile.references, positions: true});
    const unchanged = JSON.stringify(document);
    freeze(document);
    const catalog = assertValid(interpretCatalog(document, {profile}));
    assert.deepEqual(catalog.roots.map(node => node.properties.id), ['before', 'first', 'last']);
    assert.deepEqual(catalog.nodes.map(node => [node.type, node.properties.id, node.properties.category]), [
        ['item', 'before', undefined], ['section', 'first', 'A'], ['item', 'parent', 'A'],
        ['item', 'child', 'A'], ['section', 'sub', 'B'], ['item', 'other', 'B'],
        ['item', 'override', 'C'], ['item', 'leaf', 'C'], ['section', 'sibling', 'A'],
        ['item', 'sibling-card', 'A'], ['section', 'last', undefined], ['item', 'outside', undefined],
    ]);
    const first = catalog.roots[1]!;
    assert.deepEqual(first.children.map(node => node.properties.id), ['parent', 'sub', 'sibling']);
    assert.equal(first.type, 'section');
    assert.equal(first.level, 1);
    assert.equal(first.marker, undefined);
    assert.equal(first.item, undefined);
    assert.equal(first.description.length, 2);
    assert.equal(first.annotations.length, 2);
    assert.equal(first.position!.end.offset, source.indexOf('# Last'));
    assert.equal(catalog.nodes[2]!.description[0]!.type, 'heading');
    assert.equal(catalog.nodes[5]!.provenance.category![0]!.sourceKey, catalog.nodes[4]!.key);
    assert.deepEqual(catalog.nodes[5]!.declared.map(declaration => declaration.name), ['id']);
    assert.equal(JSON.stringify(document), unchanged);
    const view = projectCatalog(catalog);
    assert.equal(view.roots[1]!.type, 'section');
    assert.equal(view.roots[1]!.level, 1);
    assert.equal(Object.hasOwn(view.roots[1]!, 'marker'), false);
});

test('section declarations come only from the heading and an immediately following paragraph', () => {
    const catalog = assertValid(parseCatalog(`# First [one][id]

[A][category]

[B][category]

## Empty

### Child

- [card][id]

# List first

- [list-card][id]

[C][category]

# Quote first

> [D][category]

[E][category]`, {profile}));
    assert.deepEqual(catalog.nodes.map(node => node.properties.category), ['A', 'A', 'A', 'A', undefined, undefined, undefined]);
    assert.equal(parseCatalog('# [A][category]\n\n[B][category]', {profile}).diagnostics[0]!.code, 'cat.duplicate');
});

test('ATX and Setext headings have identical semantics without source coordinates or host state', () => {
    const forms = ['# [A][category]\n\n- child', '[A][category]\n===\n\n- child', '## [A][category]\n\n- child', '[A][category]\n---\n\n- child'];
    for (const [index, text] of forms.entries()) {
        const document = structuredClone(parseMarkdown(text, {references: profile.references}));
        delete document.source;
        const catalog = assertValid(interpretCatalog(document, {profile}));
        assert.equal(catalog.roots.length, 1);
        assert.equal(catalog.roots[0]!.level, index < 2 ? 1 : 2);
        assert.equal(catalog.roots[0]!.children[0]!.properties.category, 'A');
        assert.equal(catalog.nodes.every(node => !node.position), true);
    }
});

test('parser-neutral transparent containers do not hide headings or interrupt section scope', () => {
    const document = parseMarkdown('# Root [A][category]\n\n- first\n\n## Subsection\n\n- last', {references: profile.references});
    const expected = projectCatalog(assertValid(interpretCatalog(document, {profile}))).roots;
    document.blocks = [
        {type: 'container', md: '', children: document.blocks.slice(0, -1)},
        document.blocks.at(-1)!,
    ];
    delete document.source;
    assert.deepEqual(projectCatalog(assertValid(interpretCatalog(document, {profile}))).roots, expected);
});

test('quoted headings, code and HTML retain their content without opening sections or declaring properties', () => {
    const catalog = assertValid(parseCatalog(`# Real [A][category]

> # Quote [B][category]
>
> - quoted

\`\`\`md
# Code [C][category]
\`\`\`

<div>
# HTML [D][category]
</div>

- item

  # In item [E][category]

  - nested`, {profile}));
    assert.deepEqual(catalog.nodes.map(node => [node.type, node.properties.category]), [['section', 'A'], ['item', 'A'], ['item', 'A']]);
    assert.equal(catalog.roots[0]!.description.length, 3);
});

test('section filtering removes its full source range and retains adjacent sections with correct callback owners', () => {
    const catalog = assertValid(parseCatalog(`Preamble.

# Secret [yes][hidden]

[private][id]

Secret description.

- secret item

### Nested

- secret nested

# Public [public][id]

Visible paragraph [link](https://example.org).

- visible item [item][id]

  ## Item description

## Empty

# Final

Final text.`, {profile}));
    const before = renderCatalog(catalog);
    const view = projectCatalog(catalog, {allow: node => node.properties.hidden !== 'yes'});
    const owners: string[] = [];
    const html = renderCatalog(catalog, {projection: view, annotation: (_annotation, node) => {
        owners.push(`${node?.type}:${node?.properties.id}`);
        return {tag: 'span'};
    }, link: (_link, node) => {
        owners.push(`link:${node?.type}:${node?.properties.id}`);
        return undefined;
    }});
    assert.doesNotMatch(html, /Secret|secret|private|Nested/);
    assert.match(html, /Preamble/);
    assert.match(html, /Visible paragraph/);
    assert.match(html, /Item description/);
    assert.match(html, /Final text/);
    assert.match(html, /<h2[^>]*>Empty<\/h2>/);
    assert.deepEqual(owners, ['section:public', 'link:section:public', 'item:item']);
    assert.equal(renderCatalog(catalog), before);
    const search = projectCatalog(catalog, {match: node => node.properties.id === 'item'});
    assert.equal(search.roots.length, 1);
    assert.equal(search.roots[0]!.properties.id, 'public');
    assert.equal(search.roots[0]!.children[0]!.properties.id, 'item');
    assert.doesNotMatch(renderCatalog(catalog, {projection: search}), /Final text|>Empty</);
});

test('REF addresses sections by explicit id and preserves existing item paths and target restrictions', () => {
    const catalog = assertValid(parseCatalog(`# Section [section][id]

03. [parent][id]

    7. [child][id]

## Subsection [sub][id]

- [leaf][id]`, {profile}));
    const index = createReferenceIndex({c: catalog});
    assert.equal(index.resolve('smdn-ref:section').node.type, 'section');
    assert.equal(index.resolve('smdn-ref:section/03/7').node.properties.id, 'child');
    assert.equal(index.resolve('smdn-ref:parent/7').node.properties.id, 'child');
    assert.equal(index.resolve('smdn-ref:section/sub/leaf').node.properties.id, 'leaf');
    assert.throws(() => index.resolve('smdn-ref:Section'), /не найдена/);
    const items = createReferenceIndex({c: catalog}, {target: node => node.type === 'item'});
    assert.throws(() => items.resolve('smdn-ref:section'), /не найдена/);
    assert.equal(items.resolve('smdn-ref:parent/child').node.properties.id, 'child');
    const view = projectCatalog(catalog, {allow: node => node.properties.id !== 'sub'});
    assert.equal(index.resolveVisible('smdn-ref:leaf', new Map([['c', view]])), undefined);
});
