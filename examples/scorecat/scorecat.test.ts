import {parseCatalog} from 'smdn/adapters/markdown-it';
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {projectCatalog} from 'smdn/cat';
import {
    parseFileReference, parseScorecat, renderScorecat, scorecatFileAccess, scorecatProfile, scorecatView,
} from './index.js';

const source = `# Мессы

- [Karl Jenkins][author] — [Месса](mass.pdf "smdn:fid"), [Missa][name]
    + [Человек с оружием][tr]
    + [Клавир](mass-vocal.pdf "smdn:file") [admin][access]
    + [Партии](mass-parts.pdf "smdn:file")
    1. [Kyrie](kyrie "smdn:id")
    3. [Gloria](mass.pdf#page=22 "smdn:file") [gloria][id]`;

test('ScoreCat uses ANN/CAT mechanisms for expansion, copies and access', () => {
    const catalog = parseScorecat(source);
    assert.equal(catalog.roots[0]!.type, 'section');
    const root = catalog.roots[0]!.children[0]!;
    assert.deepEqual(root.properties.name, ['Месса', 'Missa']);
    assert.deepEqual(root.properties.author, ['Karl Jenkins']);
    assert.deepEqual(root.properties.tr, ['Человек с оружием']);
    assert.deepEqual(root.properties.file, ['mass.pdf', 'mass-vocal.pdf', 'mass-parts.pdf']);
    assert.equal(root.properties.id, 'mass');
    assert.deepEqual(root.children[1]!.properties.name, ['Клавир']);
    assert.equal(root.children[1]!.properties.access, 'admin');
    assert.deepEqual(root.children[3]!.properties.name, ['Kyrie']);
    assert.equal(root.children[3]!.properties.id, 'kyrie');
    assert.equal(root.children[3]!.properties.file, undefined);
    assert.equal(root.properties.fid, undefined);
    assert.equal(root.declared.filter(value => value.name === 'file').length, 1);
    assert.equal(root.provenance.file![1]!.sourceKey, root.children[1]!.key);
});

test('hidden supplement properties cannot leak through the parent projection or HTML', () => {
    const catalog = parseScorecat(source);
    const user = scorecatView(catalog, 'user');
    const admin = scorecatView(catalog, 'admin');
    assert.deepEqual(user.roots[0]!.children[0]!.properties.file, ['mass.pdf', 'mass-parts.pdf']);
    assert.deepEqual(admin.roots[0]!.children[0]!.properties.file, ['mass.pdf', 'mass-vocal.pdf', 'mass-parts.pdf']);
    assert.doesNotMatch(renderScorecat(catalog), /Клавир|mass-vocal/);
    assert.match(renderScorecat(catalog, 'admin'), /data-file="mass-vocal.pdf"/);
    assert.match(renderScorecat(catalog), /data-file="mass.pdf" data-fragment="page=22"/);
    assert.deepEqual(catalog.roots[0]!.children[0]!.properties.file, ['mass.pdf', 'mass-vocal.pdf', 'mass-parts.pdf']);
});

test('search filters own names, preserves context for supplements, and keeps effective values', () => {
    const catalog = parseScorecat(source);
    const view = scorecatView(catalog, 'admin', 'Клавир');
    assert.equal(view.roots.length, 1);
    assert.equal(view.roots[0]!.children.length, 1);
    assert.equal(view.roots[0]!.children[0]!.children.length, 1);
    assert.deepEqual(view.roots[0]!.children[0]!.properties.file, ['mass.pdf', 'mass-vocal.pdf', 'mass-parts.pdf']);
    assert.equal(scorecatView(catalog, 'user', 'Клавир').roots.length, 0);
});

test('copies keep source order, repeats, local names and a single id source', () => {
    const catalog = parseScorecat('- [A][author] [X][name]\n  + [B][author] [B][author]\n  + [Detail](dir/work.tar.pdf#page=3 "smdn:fid")');
    assert.deepEqual(catalog.roots[0]!.properties.author, ['A', 'B', 'B']);
    assert.deepEqual(catalog.roots[0]!.properties.name, ['X']);
    assert.equal(catalog.roots[0]!.properties.id, 'work.tar');
    assert.deepEqual(catalog.roots[0]!.children[1]!.properties.name, ['Detail']);
    assert.throws(() => parseScorecat('- [x][id]\n  + [x][id]'), /Повтор одиночного/);
    assert.throws(() => parseScorecat('- [N](work.pdf "smdn:fid") [work][id]'), /Повтор одиночного/);
    assert.equal(parseScorecat('- [N](.hidden "smdn:fid")').roots[0]!.properties.id, '.hidden');
});

test('file reference validation does not percent-decode, discard fragments or fall back from an empty URL', () => {
    for (const reference of ['', '../a.pdf', '/a.pdf', 'a//b', 'a/', 'a%20b', 'a b.pdf', 'a#', 'a#page=0',
        'a#page=01', 'a#page=1#other', 'a#chapter=2']) {
        assert.throws(() => parseFileReference(reference), Error, reference);
    }
    assert.equal(parseFileReference('папка/Ноты.pdf#page=99999999999999999999').page, '99999999999999999999');
    assert.throws(() => parseScorecat('- [fallback.pdf](<> "smdn:file")'), /Недопустимый ключ/);
    assert.throws(() => parseScorecat('- [Fallback](<> "smdn:id")'), /Недопустимое значение/);
    const text = parseScorecat('- [mass.pdf#page=22][file]');
    assert.deepEqual(text.roots[0]!.properties.file, ['mass.pdf#page=22']);
    assert.deepEqual(text.roots[0]!.properties.name, ['mass.pdf#page=22']);
    assert.equal(parseScorecat('- [A](dir/a%20b.pdf "smdn:id")').roots[0]!.properties.id, 'dir/a%20b.pdf');
});

test('ScoreCat nesting, repeats, unknown properties and access restrictions are checked', () => {
    for (const markdown of ['+ orphan', '# Section\n\n+ orphan', '- work\n  + detail\n    - bad', '- [bad][access]',
        '- [x](smdn: "unknown")', '- [x][id]\n- [x][id]', '1. a\n1. b']) {
        assert.throws(() => parseScorecat(markdown), Error, markdown);
    }
    assert.doesNotThrow(() => parseScorecat('- [A][id]\n  - [kyrie][id]\n- [B][id]\n  - [kyrie][id]'));
    assert.doesNotThrow(() => parseScorecat('- x\n  1. a\n\n  Paragraph\n\n  1. b'));
    const catalog = parseScorecat('- [admin][access]\n  - [all][access]\n    + detail');
    assert.ok(catalog.nodes.every(node => node.properties.access === 'admin'));
    assert.equal(scorecatView(catalog, 'user').roots.length, 0);
});

test('file access uses strictest source restriction over the entire connected library, regardless of page', () => {
    const open = parseScorecat('- [Open](same.pdf#page=2 "smdn:file")');
    const closed = parseScorecat('- Work\n  + [Closed](same.pdf#page=3 "smdn:file") [admin][access]');
    const access = scorecatFileAccess([open, closed]);
    assert.equal(access.get('same.pdf'), 'admin');
    assert.equal(access.has('unknown.pdf'), false);
    assert.doesNotMatch(renderScorecat(open, 'user', [open, closed]), /data-file/);
    assert.match(renderScorecat(open, 'admin', [open, closed]), /data-file="same.pdf"/);
});

test('profile specification final example parses as written', () => {
    const spec = readFileSync(new URL('../../docs/domains/scorecat.md', import.meta.url), 'utf8');
    const example = spec.split('## 5. Пример')[1]!.match(/\`\`\`markdown\n([\s\S]*?)\`\`\`/)![1]!;
    const catalog = parseCatalog(example, {profile: scorecatProfile});
    assert.deepEqual(catalog.diagnostics, []);
    assert.equal(catalog.roots.length, 1);
    assert.equal(catalog.nodes.filter(node => node.type === 'section').length, 2);
    assert.equal(catalog.roots[0]!.children[0]!.properties.id, 'jenkins-the-armed-man');
});

test('search cannot match copied properties from a forbidden supplement', () => {
    const catalog = parseScorecat('- Work\n  + [Secret author][author] [admin][access]');
    const match = (node: import('smdn/cat').ProjectionCandidate) =>
        (node.properties.author as string[] | undefined)?.includes('Secret author') ?? false;
    const user = projectCatalog(catalog, {allow: node => node.properties.access !== 'admin', match});
    assert.equal(user.roots.length, 0);
    assert.equal(projectCatalog(catalog, {match}).roots.length, 1);
});
