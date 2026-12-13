import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {parseMessages, formatMessages, messageProperty as p, messageValue, streamValue, type MessageConversation} from '../cards/messages.js';

const chat = (body: string | undefined): MessageConversation => ({
    title: 'Чат', properties: [], participants: [{marker: 'Я:', properties: [p('name', 'Михаил')]}, {marker: 'А:', properties: [p('name', 'Агент')]}],
    streamDefinitions: [{id: 'source', properties: [p('name', 'Оригинал')]}, {id: 'ru', properties: [p('name', 'Русский'), p('inLanguage', 'ru'), p('translationOf', 'source')]}],
    messages: [{line: 1, sender: 'Я:', properties: [p('id', 'wa-01'), p('wa-status', 'sent'), p('wa-status', 'delivered')], streams: [
        {stream: 'source', properties: [], ...(body === undefined ? {} : {body})}, {stream: 'ru', properties: [], body: 'Перевод'}
    ]}]
});

test('message text and stream boundaries round-trip independently of Markdown and ANN syntax', () => {
    for (const body of [undefined, '', '\n', '\n\n', 'x\n', '  a\t  \n\n\nб', '# Header\n- А: fake\n    * [ru](smdn: "stream")', '[x](smdn: "bad name")\n[id]: smdn: "id"', '```text\nunterminated', '<script>\nno closing', 'cr\r\nnext\0']) {
        const source = formatMessages(chat(body)), parsed = parseMessages(source);
        assert.equal(parsed.messages.length, 1);
        assert.equal(parsed.messages[0]!.streams.length, 2);
        assert.equal(parsed.messages[0]!.streams[0]!.body, body);
        assert.equal(parsed.messages[0]!.streams[1]!.body, 'Перевод');
        assert.deepEqual(parsed.messages[0]!.properties.filter(v => v.name === 'wa-status').map(v => v.text), ['sent', 'delivered']);
    }
});

test('translations and previous revisions are streams of one message with explicit property precedence', async () => {
    const source = await readFile(new URL('../../docs/examples/messages-streams.md', import.meta.url), 'utf8');
    const parsed = parseMessages(source), message = parsed.messages[0]!;
    assert.equal(parsed.messages.length, 1);
    assert.equal(messageValue(message, 'id'), '101');
    assert.deepEqual(message.streams.map(s => s.stream), ['current', 'before-edit', 'ru']);
    assert.equal(message.streams[1]!.body, 'Shall we meet at 16:00?');
    assert.equal(streamValue(parsed, message, message.streams[2]!, 'inLanguage'), 'ru');
    assert.equal(streamValue(parsed, message, message.streams[0]!, 'mediaType'), 'text/plain');
    parsed.properties.push(p('mediaType', 'text/markdown'));
    message.properties.push(p('mediaType', 'text/html'));
    parsed.streamDefinitions[0]!.properties.push(p('mediaType', 'text/plain'));
    assert.equal(streamValue(parsed, message, message.streams[0]!, 'mediaType'), 'text/plain');
    message.streams[0]!.properties.push(p('mediaType', 'application/example'));
    assert.equal(streamValue(parsed, message, message.streams[0]!, 'mediaType'), 'application/example');
});

test('single-stream files, anonymous events and unknown ANN values stay readable without interpretation of payload links', async () => {
    const sample = parseMessages(await readFile(new URL('../../docs/examples/messages.md', import.meta.url), 'utf8'));
    assert.equal(sample.messages.length, 3);
    assert.equal(sample.streamDefinitions.length, 0);
    assert.equal(sample.messages[0]!.body, 'Привет! Встретимся сегодня в 16:15?');
    const source = '# Chat\n\n+ [X:](smdn: "id")\n\n- : [`{"a":[1,null,"1"]}`](smdn: "unknown")\n\n    [x](smdn: "bad name")\n';
    const parsed = parseMessages(source);
    assert.equal(parsed.messages[0]!.sender, undefined);
    assert.equal(parsed.messages[0]!.properties[0]!.md, '`{"a":[1,null,"1"]}`');
    assert.equal(parsed.messages[0]!.body, '[x](smdn: "bad name")');
    assert.equal(parseMessages(formatMessages(parsed)).messages[0]!.body, parsed.messages[0]!.body);
});

test('unknown senders, duplicate stream occurrences and conflicting content representations are rejected', () => {
    const valid = formatMessages(chat('Hello'));
    assert.throws(() => parseMessages(valid.replace('- Я:', '- Z:')), /не объявлен/);
    assert.throws(() => parseMessages(valid.replace('[ru](smdn: "stream")', '[source](smdn: "stream")')), /повторное вхождение/);
    assert.throws(() => parseMessages(valid.replace('[source](smdn: "stream")', '[missing](smdn: "stream")')), /не объявлен/);
    assert.throws(() => parseMessages(valid.replace('    * [source](smdn: "stream")', '    * [source](smdn: "stream") [`"x"`](smdn: "content")')), /альтернативные/);
});
