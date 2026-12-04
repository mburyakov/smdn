import assert from 'node:assert/strict';
import test from 'node:test';
import {cardId, parseCardDocument, readDocument} from './cards.js';
import {cardUrl} from './address.js';

const card = (name: string) => `- [${name}](smdn: "name")`;

test('compact references search exactly the same directory and keep literal names and open relation types', () => {
    const name = 'План / 100% #1 %2F';
    const source = card('Начало') + `\n\n  [${name}](smdn-ref: "use")`;
    const parsed = parseCardDocument(source, 'notes/move.md');
    const targets = new Map([
        ['notes/clothes.md', [name]],
        ['clothes.md', [name]],
        ['notes/sub/clothes.md', [name]],
        ['other/clothes.md', [name]],
    ]);
    const result = parsed.render(targets);
    const relation = result.cards[0]!.relations[0]!;
    assert.deepEqual(relation, {target: name, label: name, type: 'use', targetId: cardId(name), targetUrl: cardUrl('notes/clothes.md', name)});
    assert.ok(result.html.includes(`href="${relation.targetUrl}"`));
    assert.ok(result.cards[0]!.html.includes(`href="${relation.targetUrl}"`));
    assert.match(parsed.render().cards[0]!.relations[0]!.error!, /не найдена/);
    assert.equal(parsed.render(targets).html, result.html);

    // use displays an occurrence without declaring another target name.
    const list = readDocument(`# Переезд\n\n- [${name}](smdn-ref: "use")`, 'notes/move.md', targets);
    assert.equal(list.cards.length, 1);
    assert.equal(list.cards[0]!.use!.target, name);
    assert.deepEqual(parseCardDocument(`# Переезд\n\n- [${name}](smdn-ref: "use")`).names, []);
    assert.ok(list.html.includes(`href="${relation.targetUrl}"`));
});

test('duplicate targets are ambiguous even when one is local; drafts replace the current disk index', () => {
    const source = card('Начало') + '\n\n  [Цель](smdn-ref: "use")';
    const targets = new Map([['move.md', ['Цель']], ['clothes.md', ['Цель']]]);
    const draft = readDocument(source, 'move.md', targets);
    assert.equal(draft.cards[0]!.relations[0]!.targetUrl, cardUrl('clothes.md', 'Цель'));
    const ambiguous = readDocument(source + '\n\n' + card('Цель'), 'move.md', targets);
    const relation = ambiguous.cards[0]!.relations[0]!;
    assert.match(relation.error!, /Неоднозначная.*move\.md.*clothes\.md/);
    assert.equal(relation.targetId, undefined);
    assert.equal(relation.targetUrl, undefined);
    assert.match(ambiguous.html, /missing-reference/);
    const invalid = readDocument(card('Начало') + '\n\n  [Цель](smdn-ref:%FF)', 'move.md', targets);
    assert.ok(invalid.cards[0]!.relations[0]!.error);
    assert.equal(invalid.cards[0]!.relations[0]!.targetId, undefined);
});

test('explicit file references select their catalog across folders and cannot escape the workspace', () => {
    const name = 'План / 100% #1';
    const source = card('Начало') + `\n\n  [произвольная подпись](smdn-ref:../other/cards.md#${encodeURIComponent(name)} "smdn:зависит-от")`;
    const parsed = parseCardDocument(source, 'notes/move.md');
    const targets = new Map([['notes/move.md', [name]], ['notes/cards.md', [name]], ['other/cards.md', [name]]]);
    const relation = parsed.render(targets).cards[0]!.relations[0]!;
    assert.equal(relation.error, undefined);
    assert.equal(relation.targetUrl, cardUrl('other/cards.md', name));
    assert.equal(relation.label, 'произвольная подпись');
    assert.equal(relation.type, 'зависит-от');
    assert.match(parsed.render().cards[0]!.relations[0]!.error!, /не найдена/);
    const invalid = readDocument(card('Начало') + '\n\n  [вне](smdn-ref:../../outside.md#X)', 'notes/move.md', targets);
    assert.match(invalid.cards[0]!.relations[0]!.error!, /за пределами проекта/);
});
