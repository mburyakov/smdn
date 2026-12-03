import {parseAnnotations} from '../src/adapters/markdown-it/index.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import {assertValid, plainText, propertyReferences, SmdnError} from '../src/ann/index.js';

test('ANN is independent of catalogs and preserves both components before URI normalization', () => {
    const source = '[a \\* b &amp; c](SMDN: "Имя") [Ноты](папка/Ноты.pdf "SmDn:file") [x](<> "smdn:p")';
    const result = assertValid(parseAnnotations(source));
    assert.deepEqual(result.annotations.map(({name, md, url, form}) => ({name, md, url, form})), [
        {name: 'Имя', md: 'a \\* b &amp; c', url: undefined, form: 'service'},
        {name: 'file', md: 'Ноты', url: 'папка/Ноты.pdf', form: 'link'},
        {name: 'p', md: 'x', url: '', form: 'link'},
    ]);
    assert.equal(plainText(result.annotations[0]!), 'a * b & c');
    assert.equal(result.source, source);
    assert.ok(!Object.hasOwn(result.annotations[0]!, 'url'));
});

test('CommonMark labels, entities, parentheses, escapes and code are interpreted once', () => {
    const result = assertValid(parseAnnotations('[**A** `&amp; _x_` &amp;ast; ![alt](img.png) <i>B</i><!-- c -->](a(b)c&amp;d "smdn:p")'));
    assert.equal(result.annotations[0]!.url, 'a(b)c&d');
    assert.equal(plainText(result.annotations[0]!), 'A &amp; _x_ &ast; alt B');
    assert.equal(result.annotations[0]!.md, '**A** `&amp; _x_` &amp;ast; ![alt](img.png) <i>B</i><!-- c -->');
    const literal = assertValid(parseAnnotations('[a\\_b &bsol;*](smdn: "p")')).annotations[0]!;
    assert.equal(plainText(literal), 'a_b \\*');
});

test('annotations in code, raw HTML constructs and image URLs are excluded', () => {
    const result = assertValid(parseAnnotations(`\`[x](smdn: "p")\`

\`\`\`md
[x](smdn: "p")
\`\`\`

<!-- [x](smdn: "p") -->

<div>
[x](smdn: "p")
</div>

![x](smdn: "p")

![before [**A**](smdn: "author") after](cover.png)`));
    assert.deepEqual(result.annotations.map(a => [a.name, plainText(a)]), [['author', 'A']]);
});

test('all CommonMark reference forms resolve profile definitions without changing source', () => {
    const source = '[Автор][ AUTHOR ] [name][] [name]\n\n[author]: smdn: "author"';
    const result = assertValid(parseAnnotations(source, {references: propertyReferences(['author', 'name'])}));
    assert.deepEqual(result.annotations.map(a => [a.name, a.md, a.definition?.predefined]), [
        ['author', 'Автор', false], ['name', 'name', true], ['name', 'name', true],
    ]);
    assert.equal(result.source, source);
    assert.equal(result.definitions.length, 2);
    assert.deepEqual(parseAnnotations('[x][name]').annotations, []);
});

test('normalized reserved definitions conflict even when unused or repeated later', () => {
    const options = {references: propertyReferences(['a b'])};
    assert.equal(parseAnnotations('[A  B]: smdn: "a b"', options).diagnostics.length, 0);
    assert.equal(parseAnnotations('[A  B]: other', options).diagnostics[0]?.code, 'ann.reference-conflict');
    assert.equal(parseAnnotations('[a b]: smdn: "a b"\n[A  B]: other', options).diagnostics[0]?.code, 'ann.reference-conflict');
    assert.equal(parseAnnotations('', {references: [
        {label: 'R', url: 'smdn:', title: 'p'}, {label: 'r', url: 'smdn:', title: 'p'},
    ]}).diagnostics[0]?.code, 'ann.reference');
});

test('form/name failures are diagnosed with source positions and omitted from valid annotations', () => {
    for (const source of ['[x](smdn:)', '[x](smdn: "")', '[x](smdn: "bad name")',
        '[x](smdn:p "p")', '[x](a "smdn:")', '[x](smdn: "x&#xA0;y")', '[x](smdn: "x&#9;y")']) {
        const result = parseAnnotations(source, {positions: true});
        assert.equal(result.annotations.length, 0, source);
        assert.ok(result.diagnostics[0]?.position, source);
        assert.throws(() => assertValid(result), SmdnError);
    }
    const result = assertValid(parseAnnotations('[x](name) [x](url "title") [x](url "smdn:person/name")(smdn:q)'));
    assert.deepEqual(result.annotations.map(a => a.name), ['person/name']);
});

test('source spans survive nested lists, image descriptions, multiline labels and CRLF', () => {
    const source = '- Outer\r\n  - ![before [A](smdn: "author")](cover.png) [first\r\n    second](smdn: "name")\r\n';
    const result = assertValid(parseAnnotations(source, {positions: true}));
    const [author, name] = result.annotations;
    assert.equal(author!.position!.start.line, 2);
    assert.equal(source.slice(author!.position!.start.offset, author!.position!.end.offset), '[A](smdn: "author")');
    assert.equal(author!.source, '[A](smdn: "author")');
    assert.equal(name!.position!.start.line, 2);
    assert.equal(name!.position!.end.line, 3);
    assert.equal(name!.md, 'first\nsecond');
    assert.equal(plainText(name!), 'first second');
});

test('ANN keeps repeats, case, empty text, URL percent escapes and reference first-definition wins', () => {
    const result = assertValid(parseAnnotations('[](smdn: "P") [ ](smdn: "p") [x](a%20b "smdn:p") [x][r]\n\n[r]: a&amp;b "smdn:p"\n[r]: other "smdn:q"'));
    assert.deepEqual(result.annotations.map(a => [a.name, a.md, a.url]), [
        ['P', '', undefined], ['p', ' ', undefined], ['p', 'x', 'a%20b'], ['p', 'x', 'a&b'],
    ]);
    assert.equal(result.definitions.length, 2);
});

test('REF autolinks are links without ANN; normal REF links may also carry ANN', () => {
    const result = assertValid(parseAnnotations('<smdn-ref:kyrie> [K](smdn-ref:mass/1 "smdn:work")'));
    assert.equal(result.links.length, 2);
    assert.equal(result.links[0]!.autolink, true);
    assert.equal(result.annotations.length, 1);
    assert.equal(result.annotations[0]!.url, 'smdn-ref:mass/1');
});

test('partially consumed indentation tabs map back to exact source characters', () => {
    for (const prefix of ['\t', '\t\t', '  \t']) {
        const source = `- before\n${prefix}[A](smdn: "p")`;
        const annotation = assertValid(parseAnnotations(source, {positions: true})).annotations[0]!;
        assert.equal(annotation.source, '[A](smdn: "p")');
        assert.equal(annotation.position!.start.column, prefix.length + 1);
        assert.equal(source.slice(annotation.position!.start.offset, annotation.position!.end.offset), annotation.source);
    }
});
