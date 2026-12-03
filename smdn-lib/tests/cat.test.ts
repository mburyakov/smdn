import {parseCatalog, renderCatalog} from '../src/adapters/markdown-it/index.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, plainText, propertyReferences} from '../src/ann/index.js';
import {defineProfile, nonEmptyString, projectCatalog, validateUniqueMarkers} from '../src/cat/index.js';
import type {CatalogNode, Value} from '../src/cat/index.js';

const profile = defineProfile({
    properties: {name: {multiple: true}, id: {validate: nonEmptyString}, status: {default: 'present'}, location: {}, access: {}},
    references: propertyReferences(['name', 'id', 'status', 'location', 'access']),
    inherit: {location: {}},
});

test('CAT keeps source, separate lists, raw numeric markers, descriptions and quoted Markdown', () => {
    const source = '# Category\n\n- [Root][name]\n  continued [a][id]\n\n  Description [ignored][id].\n\n  > - Quoted [ignored][id]\n\n  03. [First][name]\n  7) Second\n\nOutside\n\n* Other';
    const catalog = assertValid(parseCatalog(source, {profile}));
    assert.equal(catalog.source, source);
    assert.equal(catalog.roots.length, 1);
    assert.equal(catalog.roots[0]!.type, 'section');
    assert.equal(catalog.roots[0]!.children.length, 2);
    const root = catalog.roots[0]!.children[0]!;
    assert.deepEqual(root.properties.name, ['Root']);
    assert.equal(root.properties.id, 'a');
    assert.equal(root.annotations.length, 2);
    assert.equal(root.description.length, 2);
    assert.equal(root.children.length, 2);
    assert.deepEqual(root.children.map(n => n.marker), [
        {ordered: true, format: 'N.', text: '03.', value: '03'},
        {ordered: true, format: 'N)', text: '7)', value: '7'},
    ]);
    assert.notEqual(root.children[0]!.list, root.children[1]!.list);
    assert.equal(catalog.nodes.length, 5);
    assert.match(renderCatalog(catalog), /<h1[^>]*>Category<\/h1>/);
    assert.match(renderCatalog(catalog), /Outside/);
});

test('only an initial paragraph declares properties; code and HTML create no objects', () => {
    const source = '-\n  # Heading\n\n  [description][id]\n\n\`\`\`md\n- [fake][id]\n\`\`\`\n\n<div>\n- [fake][id]\n</div>';
    const catalog = assertValid(parseCatalog(source, {profile}));
    assert.equal(catalog.nodes.length, 1);
    assert.equal(catalog.nodes[0]!.header, undefined);
    assert.equal(catalog.nodes[0]!.properties.id, undefined);
    assert.equal(catalog.nodes[0]!.description.length, 2);
});

test('CAT imposes no meaning on + and has no implicit title or inherited properties', () => {
    const catalog = assertValid(parseCatalog('+ ordinary\n  - child'));
    assert.deepEqual(catalog.roots[0]!.marker, {ordered: false, format: '+', text: '+'});
    assert.equal(catalog.roots[0]!.children.length, 1);
    assert.deepEqual(Object.keys(catalog.roots[0]!.properties), []);
});

test('profile decoding, unknown properties, required fields and duplicate scalars are diagnosed', () => {
    assert.equal(parseCatalog('- [a][id] [a][id]', {profile}).diagnostics[0]?.code, 'cat.duplicate');
    assert.equal(parseCatalog('- [](smdn: "id")', {profile}).diagnostics[0]?.code, 'cat.type');
    assert.equal(parseCatalog('- [a](smdn: "unknown")', {profile}).diagnostics[0]?.code, 'cat.property');
    const required = defineProfile({properties: {n: {required: true, read: a => Number(plainText(a)), validate: v => typeof v === 'number'}}});
    assert.equal(parseCatalog('- none', {profile: required}).diagnostics[0]?.code, 'cat.required');
    assert.equal(assertValid(parseCatalog('- [42](smdn: "n")', {profile: required})).nodes[0]!.properties.n, 42);
});

test('defaults and inherited values are computed on the full tree without mutating declarations', () => {
    const catalog = assertValid(parseCatalog('- [Home][location] [lost][status]\n  - Child\n    - [Desk][location]', {profile}));
    assert.equal(catalog.nodes[1]!.properties.location, 'Home');
    assert.equal(catalog.nodes[1]!.properties.status, 'present');
    assert.equal(catalog.nodes[2]!.properties.location, 'Desk');
    assert.equal(catalog.nodes[1]!.declared.length, 0);
    assert.equal(catalog.nodes[1]!.provenance.location![0]!.sourceKey, catalog.nodes[0]!.key);
});

test('node validation sees effective values of all descendants', () => {
    const validated: string[] = [];
    const complete = defineProfile({
        properties: {status: {default: 'present'}, location: {}},
        inherit: {location: {default: 'Home'}},
        validateNode(node) {
            const visit = (child: CatalogNode) => {
                assert.equal(child.properties.status, 'present');
                assert.equal(child.properties.location, 'Home');
                child.children.forEach(visit);
            };
            node.children.forEach(visit);
            validated.push(node.key);
        },
    });
    const catalog = assertValid(parseCatalog('- parent\n  - child\n    - grandchild', {profile: complete}));
    assert.deepEqual(validated, catalog.nodes.map(node => node.key));
});

test('conditional requirements see defaults of later properties and descendants', () => {
    for (const [required, count] of [
        [(node: CatalogNode) => node.properties.status === 'present', 2],
        [(node: CatalogNode) => node.children.some(child => child.properties.status === 'present'), 1],
    ] as const) {
        const catalog = parseCatalog('- parent\n  - child', {positions: true, profile: {
            properties: {detail: {required}, status: {default: 'present'}},
        }});
        assert.deepEqual(catalog.diagnostics.map(diagnostic => diagnostic.code), Array(count).fill('cat.required'));
        assert.equal(catalog.diagnostics[0]!.position, catalog.roots[0]!.position);
    }
});

test('local defaults are applied after inheritance over the full tree', () => {
    const catalog = assertValid(parseCatalog('- parent\n  - child\n  - [explicit](smdn: "location")\n    - descendant', {profile: {
        properties: {location: {default: 'local'}},
        inherit: {location: {merge: (parent, own) => own ?? (parent === undefined ? undefined : `inherited:${parent}`)}},
    }}));
    assert.deepEqual(catalog.nodes.map(node => node.properties.location), ['local', 'local', 'explicit', 'inherited:explicit']);
    assert.deepEqual(catalog.nodes[1]!.provenance.location, []);
    assert.equal(catalog.nodes[3]!.provenance.location![0]!.sourceKey, catalog.nodes[2]!.key);
});

test('multiple defaults produce independent arrays and preserve declared values', () => {
    for (const fallback of ['fallback', '', 0, false]) {
        const catalog = assertValid(parseCatalog('- parent\n  - child\n- [own](smdn: "tag")', {profile: {
            properties: {tag: {multiple: true, default: fallback}},
        }}));
        assert.deepEqual(catalog.nodes.map(node => node.properties.tag), [[fallback], [fallback], ['own']]);
        assert.notEqual(catalog.nodes[0]!.properties.tag, catalog.nodes[1]!.properties.tag);
        assert.deepEqual(catalog.nodes[0]!.provenance.tag, []);
        assert.equal(catalog.nodes[0]!.declared.length, 0);
    }
});

test('declarations, defaults and inherited results share value validation', () => {
    // Include malformed JavaScript callback results as well as typed non-finite numbers.
    for (const invalid of [NaN, Infinity, -Infinity, {}, ['unexpected'], '']) {
        const value = invalid as Value;
        for (const origin of ['declaration', 'default', 'inheritance default', 'merge']) {
            const catalog = parseCatalog(origin === 'declaration' ? '- [x](smdn: "n")' : '- root', {positions: true, profile: {
                properties: {n: {
                    read: () => value,
                    ...(origin === 'default' ? {default: value} : {}),
                    ...(typeof value === 'string' ? {validate: nonEmptyString} : {}),
                }},
                inherit: origin === 'inheritance default' ? {n: {default: value}}
                    : origin === 'merge' ? {n: {merge: () => value}} : undefined,
            }});
            assert.deepEqual(catalog.diagnostics.map(diagnostic => diagnostic.code), ['cat.type'], `${origin}: ${String(invalid)}`);
            assert.ok(catalog.diagnostics[0]!.position);
        }
    }
});

test('search retains ancestors and does not bypass mandatory subtree exclusion', () => {
    const catalog = assertValid(parseCatalog('- [Root][name]\n  - [Hidden][name] [admin][access]\n    - [Needle][name]\n  - [Needle][name]', {profile}));
    const view = projectCatalog(catalog, {
        allow: node => node.properties.access !== 'admin',
        match: node => (node.properties.name as string[] | undefined)?.includes('Needle') ?? false,
    });
    assert.equal(view.roots.length, 1);
    assert.equal(view.roots[0]!.children.length, 1);
    assert.equal(view.nodes.size, 2);
    assert.equal(catalog.nodes.length, 4);
    assert.equal(view.nodes.get(catalog.nodes[3]!.key)!.properties.location, undefined);
});

test('marker uniqueness can be scoped to CommonMark lists; base CAT preserves all duplicates', () => {
    const catalog = assertValid(parseCatalog('- Parent\n  1. a\n  1. b\n\n  Paragraph\n\n  1. c'));
    assert.throws(() => validateUniqueMarkers(catalog, 'list'), /Повтор маркера/);
    const separate = assertValid(parseCatalog('- Parent\n  1. a\n\n  Paragraph\n\n  1. c'));
    assert.doesNotThrow(() => validateUniqueMarkers(separate, 'list'));
    assert.throws(() => validateUniqueMarkers(separate, 'siblings'), /Повтор маркера/);
});

test('HTML rendering preserves markers, filters tokens, handles URL policy, and is repeatable', () => {
    const source = '# Title\n\n- [A][name]\n\n  03. [secret][name] [admin][access]\n  9. **Visible**\n\n<aside>raw</aside>\n\n[x](javascript:alert(1)) ![x](javascript:alert(1))';
    const catalog = assertValid(parseCatalog(source, {profile}));
    const before = renderCatalog(catalog);
    const view = projectCatalog(catalog, {allow: node => node.properties.access !== 'admin'});
    const html = renderCatalog(catalog, {projection: view});
    assert.doesNotMatch(html, /secret|javascript:/);
    assert.match(html, /data-marker="9\."/);
    assert.match(html, /value="9"/);
    assert.match(html, /<h1[^>]*>Title<\/h1>/);
    assert.match(html, /&lt;aside&gt;raw&lt;\/aside&gt;/);
    assert.match(renderCatalog(catalog, {allowHtml: true}), /<aside>raw<\/aside>/);
    assert.equal(renderCatalog(catalog), before);
    assert.match(before, /data-marker="03\."/);
    assert.throws(() => renderCatalog(catalog, {projection: projectCatalog(parseCatalog('other'))}), /другому каталогу/);
});

test('callbacks can style ANN or resolve links without reinterpreting Markdown', () => {
    const catalog = assertValid(parseCatalog('- [**Name**][name]\n\n[work](smdn-ref:x)', {profile}));
    const html = renderCatalog(catalog, {
        annotation: () => ({tag: 'span', attributes: {class: 'name', title: '<name>'}}),
        link: link => link.url.startsWith('smdn-ref:') ? {tag: 'a', attributes: {href: '#target'}} : undefined,
    });
    assert.match(html, /class="name" title="&lt;name&gt;"><strong>Name<\/strong><\/span>/);
    assert.match(html, /href="#target">work<\/a>/);
    assert.match(renderCatalog(catalog), /data-smdn-ref="smdn-ref:x"/);
});

test('non-one ordered markers do not interrupt a CommonMark paragraph', () => {
    const catalog = assertValid(parseCatalog('- [a][id]\n  03. [b][name]', {profile}));
    assert.equal(catalog.nodes.length, 1);
    assert.equal(catalog.roots[0]!.annotations.length, 2);
    assert.match(catalog.roots[0]!.header!.md, /03\./);
});
