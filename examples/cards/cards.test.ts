import assert from 'node:assert/strict';
import test from 'node:test';
import {cardId, readCards, readDocument} from './cards.js';
import {cardUrl} from './address.js';

const card = (name: string, text = '') => `- [${name}](smdn: "name")${text ? '\n\n' + text.split('\n').map(line => line ? '  ' + line : '').join('\n') : ''}`;

test('public card URLs use the file and literal name, preserving Unicode and decoding reserved characters once', () => {
    for (const file of ['clothes.md', 'заметки 100% #1.md']) {
        for (const name of ['Категория: рубашки трикотажные', 'План / 100% #1 %2F', 'A?B#C&D=é 😀']) {
            const result = readDocument(card('Начало', `[${name}](smdn-ref:)`) + '\n\n' + card(name), file);
            const target = result.cards[1]!;
            const url = new URL(target.url, 'http://localhost:4174');
            assert.equal(decodeURIComponent(url.pathname.slice(1)), file);
            assert.equal(decodeURIComponent(url.hash.slice(1)), name);
            assert.equal(url.search, '');
            assert.equal(result.cards[0]!.relations[0]!.targetId, target.id);
            assert.ok(result.cards[0]!.html.includes(`href="${target.url.replaceAll('&', '&amp;')}"`));
            assert.equal(readCards(card(name), file)[0]!.url, target.url);
        }
    }
    assert.equal(decodeURI(cardUrl('clothes.md', 'Категория: рубашки трикотажные')), '/clothes.md#Категория: рубашки трикотажные');
});

test('CAT uses list items, preserves paragraphs and supports CommonMark newlines', () => {
    for (const newline of ['\n', '\r\n', '\r']) {
        const source = card('Первая', 'Текст.\n\nЕщё абзац.') + '\n' + card('Вторая');
        const cards = readCards(source.replaceAll('\n', newline));
        assert.deepEqual(cards.map(item => item.name), ['Первая', 'Вторая']);
        assert.match(cards[0]!.html, /Текст/);
        assert.match(cards[0]!.html, /Ещё абзац/);
    }
});

test('quoted lists and code in a description do not create cards', () => {
    const source = card('Корень', '> - [Цитата](smdn: "name")\n\n```md\n- [Код](smdn: "name")\n```');
    const cards = readCards(source);
    assert.equal(cards.length, 1);
    assert.match(cards[0]!.html, /blockquote/);
    assert.match(cards[0]!.html, /<pre><code/);
});

test('names are human-readable, unique after text extraction, and independent of file order', () => {
    const source = card('**Одна**  карточка', 'Описание.') + '\n\n\n' + card('Другая карточка');
    const cards = readCards(source);
    assert.deepEqual(cards.map(item => item.name), ['Одна карточка', 'Другая карточка']);
    assert.equal(readCards(card('Другая карточка'))[0]!.id, cards[1]!.id);
    assert.throws(() => readCards(source + '\n\n\n' + card('Одна карточка')), /повторное имя/);
    assert.throws(() => readCards(card('')), /name/);
    assert.deepEqual(readCards('Обычный текст'), []);
    assert.throws(() => readCards('- [A](smdn: "name") [B](smdn: "name")'), /Повтор/);
    assert.equal(readCards(card('A', '[B](smdn: "name")'))[0]!.name, 'A');
    assert.equal(readCards(card('А') + '\n\n\n' + card('а')).length, 2);
    assert.deepEqual(readCards(' \n\t\n'), []);
});

test('arbitrary ANN properties accept repeated values and preserve formatting, URLs and open relation types', () => {
    const result = readDocument(`- [Объявление](smdn: "name") [1400](smdn: "price")
  [ждём ответа](smdn: "status") [**море**](smdn: "tag") [море](smdn: "tag")
  [источник](https://example.org/ad/123 "smdn:source")
  [исследование](research.md "smdn:attachment")
  [значение](smdn: "__proto__") [значение](smdn: "constructor")
  [значение](smdn: "toString") [точное](smdn: "Место/достоверность")
  [Локация](smdn-ref: "location")

  - [Вложенная](smdn: "name")

- [Локация](smdn: "name")`);
    assert.deepEqual(result.cards.map(card => card.name), ['Объявление', 'Вложенная', 'Локация']);
    for (const html of [result.html, result.cards[0]!.html]) {
        assert.match(html, /data-property="price">1400<\/span>/);
        assert.equal(html.match(/data-property="tag"/g)?.length, 2);
        assert.match(html, /data-property="tag"><strong>море<\/strong><\/span>/);
        assert.match(html, /<a href="https:\/\/example.org\/ad\/123"[^>]*data-property="source"[^>]*>источник<\/a>/);
        assert.match(html, /<a href="\/research.md"[^>]*data-property="attachment"[^>]*>исследование<\/a>/);
        assert.match(html, /data-property="__proto__">значение<\/span>/);
        assert.match(html, /data-property="Место\/достоверность">точное<\/span>/);
    }
    assert.deepEqual(result.cards[0]!.relations, [{
        target: 'Локация', label: 'Локация', type: 'location', targetId: result.cards[2]!.id,
    }]);
    assert.doesNotMatch(result.cards[1]!.html, /data-property="price"/);
    assert.deepEqual(result.cards[1]!.relations, []);
});

test('addressed REF remains compatible with arbitrary captions and annotated relationship types', () => {
    const source = card('Одна карточка', '[другая подпись][target]\n\n[target]: smdn-ref:Другая%20карточка "smdn:блокирует"')
        + '\n\n\n' + card('Другая карточка', '[назад](smdn-ref:Одна%20карточка)');
    const [first, second] = readCards(source);
    assert.deepEqual(first!.relations, [{target: 'Другая карточка', label: 'другая подпись', type: 'блокирует', targetId: second!.id}]);
    assert.equal(second!.relations[0]!.type, 'ссылка');
    assert.equal(second!.relations[0]!.targetId, first!.id);
    assert.ok(first!.html.includes(`href="${second!.url}"`));
    assert.match(first!.html, /другая подпись/);
    assert.doesNotMatch(first!.html, /data-property="name"/);
});

test('names retain reserved characters, percent decoding occurs once and explicit file names are checked', () => {
    const name = 'План / 100% #1';
    const [first] = readCards(card('Начало', `[цель](smdn-ref:cards.md#${encodeURIComponent(name)} "smdn:зависит-от")`)
        + '\n\n\n' + card(name));
    assert.equal(first!.relations[0]!.target, name);
    assert.equal(first!.relations[0]!.targetId, cardId(name));
    const cards = readCards(card('Начало', '[чужая](smdn-ref:other.md#A) [плохая](smdn-ref:%FF) [путь](smdn-ref:A/B)'));
    assert.ok(cards[0]!.relations.every(link => link.error && !link.targetId));
});

test('missing targets retain captions and resolve when their cards appear', () => {
    const source = card('Начало', '[Конец](smdn-ref: "зависит-от")');
    const first = readCards(source)[0]!;
    assert.match(first.html, /missing-reference/);
    assert.match(first.html, /Конец/);
    assert.equal(first.relations[0]!.error, 'Карточка «Конец» не найдена');
    assert.equal(readCards(source + '\n\n\n' + card('Конец'))[0]!.relations[0]!.targetId, cardId('Конец'));
});

test('rendering escapes raw HTML, rejects executable URLs and routes relative resources', () => {
    const result = readCards(card('Безопасный текст', '<script>alert(1)</script>\n\n[x](javascript:alert(1))\n\n![Подпись](images/picture.png)\n\n[Задачи](./tasks.md#A)'))[0]!;
    assert.doesNotMatch(result.html, /<script|href="javascript:/i);
    assert.match(result.html, /&lt;script&gt;/);
    assert.match(result.html, /data-media-path="Безопасный текст\/images\/picture.png"/);
    assert.match(result.html, /href="\/tasks\.md#A"/);
});

test('compact REF takes the target from visible text and the relationship type from title', () => {
    const [first, second] = readCards(card('Одна карточка', '[**Другая**  карточка](smdn-ref: "зависит-от")')
        + '\n\n\n' + card('Другая карточка', '[Одна карточка](smdn-ref:)'));
    assert.deepEqual(first!.relations, [{target: 'Другая карточка', label: 'Другая карточка', type: 'зависит-от', targetId: second!.id}]);
    assert.deepEqual(second!.relations, [{target: 'Одна карточка', label: 'Одна карточка', type: 'ссылка', targetId: first!.id}]);
    assert.ok(first!.html.includes(`href="${second!.url}"`));
    assert.match(first!.html, /<strong>Другая<\/strong>/);
});

test('one CommonMark reference definition supplies the relationship type for different compact targets', () => {
    const cards = readCards(card('Первая', '[Вторая][тип] и [Третья][тип]\n\n[тип]: smdn-ref: "связано-с"')
        + '\n\n\n' + card('Вторая') + '\n\n\n' + card('Третья'));
    assert.deepEqual(cards[0]!.relations.map(({target, type, targetId}) => ({target, type, targetId})), [
        {target: 'Вторая', type: 'связано-с', targetId: cards[1]!.id},
        {target: 'Третья', type: 'связано-с', targetId: cards[2]!.id},
    ]);
});

test('compact target names are literal text, including spaces, slash, hash and percent sequences', () => {
    const name = 'План / 100% #1 %2F';
    const [first] = readCards(card('Начало', `[${name}](smdn-ref: "поясняет")`) + '\n\n\n' + card(name));
    assert.equal(first!.relations[0]!.target, name);
    assert.equal(first!.relations[0]!.targetId, cardId(name));
});

test('compact links require a target label and a valid type; invalid addressed links never fall back to the label', () => {
    const [first] = readCards(card('Начало', '[](smdn-ref:) [Начало](smdn-ref: "два слова") <smdn-ref:> [Начало](smdn-ref:%FF)'));
    assert.equal(first!.relations.length, 4);
    assert.ok(first!.relations.every(link => link.error && !link.targetId));
});

test('category inherits through unnamed groups and multiple generations; explicit values override only their subtree', () => {
    const source = `- [A](smdn: "name")
- [B](smdn: "name")
- [A](smdn-ref: "category")
  - [Первый](smdn: "name") [B](smdn-ref: "связано-с")
    - Промежуточная группа
      - [Третий](smdn: "name")
        - [Четвёртый](smdn: "name") [B](smdn-ref: "category")
          - [Пятый](smdn: "name")
  - [Сосед](smdn: "name")
- [Вне группы](smdn: "name")`;
    const cards = readCards(source);
    const byName = new Map(cards.map(card => [card.name, card]));
    for (const name of ['Первый', 'Третий', 'Сосед']) {
        assert.equal(byName.get(name)!.category, 'A');
        assert.equal(byName.get(name)!.relations.find(link => link.type === 'category')!.inherited, true);
    }
    assert.equal(byName.get('Четвёртый')!.category, 'B');
    assert.equal(byName.get('Четвёртый')!.relations[0]!.inherited, undefined);
    assert.equal(byName.get('Пятый')!.category, 'B');
    assert.equal(byName.get('Пятый')!.relations[0]!.inheritedFrom, 'Четвёртый');
    assert.equal(byName.get('Вне группы')!.category, undefined);
    assert.equal(byName.get('Третий')!.relations.some(link => link.type === 'связано-с'), false);
    assert.equal(byName.get('Пятый')!.depth, 5);
    assert.equal(cards.some(card => card.name === 'Промежуточная группа'), false);
});

test('parent content and graph edges exclude child cards while retaining text after a child list', () => {
    const cards = readCards(`- [Родитель](smdn: "name")

  Текст родителя. [Цель](smdn-ref:)

  - [Потомок](smdn: "name")

    Текст потомка. [Другая цель](smdn-ref:)

  Текст после поддерева.

- [Цель](smdn: "name")
- [Другая цель](smdn: "name")`);
    assert.match(cards[0]!.html, /Текст родителя/);
    assert.match(cards[0]!.html, /Текст после поддерева/);
    assert.doesNotMatch(cards[0]!.html, /Текст потомка|Другая цель/);
    assert.deepEqual(cards[0]!.relations.map(link => link.target), ['Цель']);
    assert.deepEqual(cards[1]!.relations.map(link => link.target), ['Другая цель']);
});

test('a shared reference definition can supply category or relation types across the whole CAT document', () => {
    const cards = readCards(`- [A](smdn: "name")
- [A][category]
  - [B](smdn: "name")

    [A][related]

- [C](smdn: "name")

  [B][related]

[category]: smdn-ref: "category"
[related]: smdn-ref: "связано-с"`);
    assert.equal(cards[1]!.category, 'A');
    assert.match(cards[1]!.html, /card-reference/);
    assert.ok(cards.flatMap(card => card.relations).every(link => link.targetId && !link.error));
});

test('category is declared only in the initial paragraph and duplicate declarations are rejected', () => {
    const cards = readCards(`- [A](smdn: "name")
- [Родитель](smdn: "name")

  [A](smdn-ref: "category")

  - [Потомок](smdn: "name")`);
    assert.equal(cards[1]!.category, undefined);
    assert.equal(cards[2]!.category, undefined);
    assert.throws(() => readCards('- [X](smdn: "name") [A](smdn-ref: "category") [B](smdn-ref: "category")'), /Повтор/);
});

test('an inherited missing category remains a visible unresolved relation', () => {
    const [card] = readCards('- [Неизвестная категория](smdn-ref: "category")\n  - [Вещь](smdn: "name")');
    assert.equal(card!.category, 'Неизвестная категория');
    assert.equal(card!.relations[0]!.inherited, true);
    assert.match(card!.relations[0]!.error!, /не найдена/);
});

test('source extraction retains indentation for code and handles numbered markers and a final line without newline', () => {
    const [card] = readCards('03. [Карточка](smdn: "name")\n\n    ```text\n    example\n    ```\n\n    Последняя строка');
    assert.match(card!.html, /<pre><code/);
    assert.match(card!.html, /Последняя строка/);
});

test('editor line ranges identify nested cards, resumed parent text and section boundaries for all newline forms', () => {
    const source = `- [Родитель](smdn: "name")

  Текст родителя.

  - [Потомок](smdn: "name")

    Текст потомка.

  Продолжение родителя.

## Раздел

- [Следующая](smdn: "name")`;
    for (const newline of ['\n', '\r\n', '\r']) {
        const cards = readCards(source.replaceAll('\n', newline));
        const at = (line: number) => cards.findLast(card => card.line <= line && line <= card.endLine)?.name;
        assert.equal(at(1), 'Родитель');
        assert.equal(at(5), 'Потомок');
        assert.equal(at(7), 'Потомок');
        assert.equal(at(9), 'Родитель');
        assert.equal(at(11), undefined);
        assert.equal(at(13), 'Следующая');
    }
});

test('the full document retains surrounding text and CAT hierarchy with targets only on actual cards', () => {
    const result = readDocument(`# Документ

Вступление. [Родитель](smdn-ref:)

- Безымянная группа [Категория](smdn-ref: "category")
  - [Родитель](smdn: "name")

    Текст родителя.

    - [Потомок](smdn: "name")

      Текст потомка.

    > - [Цитата](smdn: "name")

    Текст после поддерева.

03) [Категория](smdn: "name")

Заключение.`);
    assert.deepEqual(result.cards.map(card => card.name), ['Родитель', 'Потомок', 'Категория']);
    assert.match(result.html, /<h1>Документ<\/h1>/);
    assert.match(result.html, /Вступление/);
    assert.match(result.html, /Безымянная группа/);
    assert.match(result.html, /Текст потомка/);
    assert.match(result.html, /Текст после поддерева/);
    assert.match(result.html, /Заключение/);
    assert.equal(result.html.match(/data-card-id=/g)?.length, 3);
    for (const card of result.cards) {
        assert.ok(result.html.includes(`id="${card.id}" data-card-id="${card.id}" tabindex="0" aria-label="${card.name}"`));
    }
    assert.match(result.html, /value="03" data-marker="03\)"/);
    assert.match(result.html, /<blockquote>\s*<ul>\s*<li><span data-property="name">Цитата<\/span>/);
    assert.match(result.html, /data-property="name">Родитель/);
    assert.doesNotMatch(result.cards[0]!.html, /data-property="name">Родитель|Текст потомка/);
    assert.ok(result.html.includes(`href="/cards.md#${encodeURIComponent('Родитель')}"`));
    assert.ok(result.html.includes(`href="/cards.md#${encodeURIComponent('Категория')}"`));
    assert.equal(result.cards[0]!.relations[0]!.inherited, true);
});

test('document and card previews agree about raw HTML boundaries and subsequent REF targets', () => {
    const result = readDocument(card('Начало', `<div>
[Не ссылка](smdn-ref:)
</div>

<span>[Цель](smdn-ref:)</span>

[Конец](smdn-ref:) [Нет цели](smdn-ref:)

![Изображение](images/picture.png)`)
        + '\n\n' + card('Цель') + '\n\n' + card('Конец'));
    assert.deepEqual(result.cards[0]!.relations.map(relation => relation.target), ['Цель', 'Конец', 'Нет цели']);
    for (const html of [result.html, result.cards[0]!.html]) {
        assert.doesNotMatch(html, /<div>|<span>/);
        assert.match(html, /&lt;div&gt;\n\[Не ссылка\]\(smdn-ref:\)/);
        assert.ok(html.includes(`href="/cards.md#${encodeURIComponent('Цель')}"`));
        assert.ok(html.includes(`href="/cards.md#${encodeURIComponent('Конец')}"`));
        assert.match(html, /class="missing-reference"[^>]*>Нет цели<\/span>/);
        assert.match(html, /data-media-path="Начало\/images\/picture.png"/);
    }
});

test('sections supply category to cards through subsections and lists without becoming cards', () => {
    const source = `- [A](smdn: "name")
- [B](smdn: "name")

## [A](smdn-ref: "category")

- [Родитель](smdn: "name")
  - [Потомок](smdn: "name")

### Подраздел

- [В подразделе](smdn: "name")

#### [B](smdn-ref: "category")

- [С другой категорией](smdn: "name")
  - [С собственной категорией](smdn: "name") [A](smdn-ref: "category")
    - [Глубокий потомок](smdn: "name")

### Соседний подраздел

- [Сосед](smdn: "name")

## Вне категории

- [Без категории](smdn: "name")`;
    const result = readDocument(source);
    const byName = new Map(result.cards.map(card => [card.name, card]));
    assert.equal(result.cards.length, 10);
    for (const name of ['Родитель', 'Потомок', 'В подразделе', 'Сосед', 'Глубокий потомок']) {
        const card = byName.get(name)!;
        assert.equal(card.category, 'A');
        assert.equal(card.relations.find(relation => relation.type === 'category')!.inherited, true);
    }
    assert.equal(byName.get('С другой категорией')!.category, 'B');
    assert.match(byName.get('В подразделе')!.relations[0]!.inheritedFrom!, /раздел «A»/);
    assert.equal(byName.get('С собственной категорией')!.category, 'A');
    assert.equal(byName.get('С собственной категорией')!.relations[0]!.inherited, undefined);
    assert.equal(byName.get('Без категории')!.category, undefined);
    assert.equal(byName.get('Родитель')!.depth, 0);
    assert.equal(byName.get('В подразделе')!.depth, 0);
    assert.equal(byName.get('Потомок')!.depth, 1);
    assert.equal(result.html.match(/data-card-id=/g)?.length, result.cards.length);
    assert.match(result.html, /<h2><a href="\/cards\.md#A"[^>]* class="card-reference"/);
    assert.match(result.html, /<h3>Подраздел<\/h3>/);
});

test('a category in the section initial paragraph inherits, while later prose and quoted headings do not declare it', () => {
    const result = readDocument(`- [A](smdn: "name")
- [B](smdn: "name")

## Раздел

[A][category]

[B][category]

- [Карточка](smdn: "name")

  ## Описание карточки

  [B][category]

> ## [B][category]

### Дальше

- [Потом](smdn: "name")

## Новый раздел

- [Следующая](smdn: "name")

[A][category]

[category]: smdn-ref: "category"`);
    const byName = new Map(result.cards.map(card => [card.name, card]));
    assert.equal(byName.get('Карточка')!.category, 'A');
    assert.equal(byName.get('Потом')!.category, 'A');
    assert.equal(byName.get('Следующая')!.category, undefined);
    assert.equal(byName.get('Карточка')!.relations.find(relation => relation.target === 'B')!.inherited, undefined);
    assert.match(byName.get('Карточка')!.html, /Описание карточки/);
    assert.throws(() => readCards('## [Раздел](smdn: "name")\n\n- [Карточка](smdn: "name")'), /Карточки должны быть пунктами/);
    assert.throws(() => readCards('## Раздел\n\n[Имя](smdn: "name")'), /Карточки должны быть пунктами/);
    assert.throws(() => readCards('## [A](smdn-ref: "category")\n\n[B](smdn-ref: "category")'), /Повтор/);
    const missing = readCards('## [Нет категории](smdn-ref: "category")\n\n- [Карточка](smdn: "name")')[0]!;
    assert.equal(missing.category, 'Нет категории');
    assert.equal(missing.relations[0]!.inherited, true);
    assert.match(missing.relations[0]!.error!, /не найдена/);
    assert.deepEqual(readCards('## Пустой раздел'), []);
});
