import {assertValid, interpretAnnotations, plainText, type Annotation} from 'smdn/ann';
import {interpretCatalog} from 'smdn/cat';
import {parseMarkdown} from 'smdn/adapters/markdown-it';

/** An ANN value stays an ordered pair, including unknown and repeated fields. */
export interface MessageProperty {name: string; md: string; text: string; url?: string; literal?: string}
export interface MessageEntity {properties: MessageProperty[]; body?: string}
export interface MessageParticipant extends MessageEntity {marker: string}
export interface MessageStreamDefinition extends MessageEntity {id: string}
export interface MessageStream extends MessageEntity {stream?: string}
export interface ChatMessage extends MessageEntity {sender?: string; streams: MessageStream[]; line: number}
export interface MessageConversation {
    title: string;
    properties: MessageProperty[];
    participants: MessageParticipant[];
    streamDefinitions: MessageStreamDefinition[];
    messages: ChatMessage[];
}

const markerPattern = /^[\p{L}\p{N}\p{M}_-]+:$/u;
const senderPattern = /^([\p{L}\p{N}\p{M}_-]+:|:)(?:\s|$)/u;
export const messageValue = (entity: Pick<MessageEntity, 'properties'>, name: string) => {
    const p = entity.properties.find(p => p.name === name);
    return p?.url ?? p?.text;
};
export const messageValues = (entity: Pick<MessageEntity, 'properties'>, name: string) => entity.properties.filter(p => p.name === name).map(p => p.url ?? p.text);
const markdownText = (text: string) => text.replace(/[\\`*_[\]<>#!]/g, '\\$&');
export function messageProperty(name: string, text: string, url?: string): MessageProperty {
    return {name, text, md: markdownText(text), ...(url === undefined ? {} : {url})};
}
const properties = (annotations: readonly Annotation[]): MessageProperty[] => annotations.map(a => ({
    name: a.name, md: a.md, text: plainText(a), ...(a.url === undefined ? {} : {url: a.url}),
    ...(a.inline.length === 1 && a.inline[0]!.type === 'code' ? {literal: a.inline[0]!.value} : {})
}));
const fail = (line: number, message: string): never => {throw new Error(`MESSAGES, строка ${line + 1}: ${message}`);};
function single(entity: MessageEntity, name: string, line: number, required = false) {
    const values = messageValues(entity, name);
    if (values.length > 1 || required && (!values.length || !values[0])) fail(line, `нужно ${required ? 'ровно одно непустое' : 'не более одного'} ${name}`);
    return values[0];
}

interface Frame {kind: string; start: number; end: number; headerEnd: number; streams?: Frame[]}

/** Body ranges are opaque before ANN/CAT, including reference definitions and malformed links. */
export function parseMessages(source: string): MessageConversation {
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    if (lines.some(line => line.includes('\r'))) throw new Error('MESSAGES: CR внутри содержания записывается через content');
    const skeleton = [...lines], frames: Frame[] = [];
    for (const [i, line] of lines.entries()) {
        const m = /^([+*-]) /.exec(line);
        if (m) frames.push({kind: m[1]!, start: i, end: lines.length, headerEnd: i});
    }
    for (let i = 0; i < frames.length; i++) frames[i]!.end = frames[i + 1]?.start ?? lines.length;
    const multi = frames.some(f => f.kind === '*');
    const headerEnd = (frame: Frame, indent: number) => {
        let i = frame.start + 1;
        for (; i < frame.end && lines[i] !== ''; i++) {
            if (!lines[i]!.startsWith(' '.repeat(indent + 2)) || lines[i]!.startsWith(' '.repeat(indent + 4))) fail(i, 'после заголовка нужна пустая строка');
        }
        return i;
    };
    const maskBody = (from: number, to: number, indent: number) => {
        for (let i = from; i < to; i++) {
            if (lines[i] === '') continue;
            if (!lines[i]!.startsWith(' '.repeat(indent))) fail(i, `содержание должно иметь отступ ${indent}`);
            skeleton[i] = ' '.repeat(lines[i]!.length);
        }
    };
    for (const frame of frames) {
        frame.headerEnd = headerEnd(frame, 0);
        if (frame.kind !== '-' || !multi) {maskBody(frame.headerEnd + 1, frame.end, 4); continue;}
        const streams: Frame[] = [];
        for (let i = frame.headerEnd + 1; i < frame.end; i++) if (/^ {4}\* /.test(lines[i]!)) streams.push({kind: '*', start: i, end: frame.end, headerEnd: i});
        for (let i = frame.headerEnd + 1; i < (streams[0]?.start ?? frame.end); i++) if (lines[i] !== '') fail(i, 'при объявленных потоках нужно вхождение *');
        streams.forEach((s, i) => {s.end = streams[i + 1]?.start ?? frame.end; s.headerEnd = headerEnd(s, 4); maskBody(s.headerEnd + 1, s.end, 8);});
        frame.streams = streams;
    }
    const markdown = parseMarkdown(skeleton.join('\n'), {positions: true});
    const annotated = assertValid(interpretAnnotations(markdown));
    const catalog = assertValid(interpretCatalog(markdown, {profile: {properties: Object.fromEntries(annotated.annotations.map(a => [a.name, {multiple: true}]))}}));
    const root = catalog.roots[0];
    if (catalog.roots.length !== 1 || root?.type !== 'section' || root.level !== 1) throw new Error('MESSAGES: нужен один корневой заголовок первого уровня');
    if (root.children.length !== frames.length || root.children.some(n => n.type !== 'item')) throw new Error('MESSAGES: в корневом разделе допустимы только +, * и -');
    const byLine = new Map(catalog.nodes.map(n => [n.position!.start.line - 1, n]));
    const entity = (frame: Frame, indent: number): MessageEntity => {
        const node = byLine.get(frame.start);
        if (!node || node.type !== 'item') fail(frame.start, 'не удалось прочитать объект CAT');
        const props = properties(node!.annotations), bodyLines: string[] = [];
        for (let i = frame.headerEnd + 1; i < frame.end; i++) if (lines[i]!.startsWith(' '.repeat(indent))) bodyLines.push(lines[i]!.slice(indent));
        const contents = props.filter(p => p.name === 'content');
        if (contents.length > 1 || contents.length && bodyLines.length) fail(frame.start, 'content и тело — альтернативные значения');
        let body = bodyLines.length ? bodyLines.join('\n') : undefined;
        if (contents.length) {
            if (contents[0]!.literal === undefined) fail(frame.start, 'content должен содержать JSON-строку в inline-коде');
            try {body = JSON.parse(contents[0]!.literal!);} catch {fail(frame.start, 'неверная JSON-строка content');}
            if (typeof body !== 'string') fail(frame.start, 'content должен быть строкой');
        }
        return {properties: props, ...(body === undefined ? {} : {body})};
    };
    const result: MessageConversation = {title: plainText(root.heading.inline), properties: properties(root.annotations), participants: [], streamDefinitions: [], messages: []};
    let started = false;
    for (const frame of frames) {
        if (frame.kind !== '-') {
            if (started) fail(frame.start, 'объявления должны предшествовать сообщениям');
            const e = entity(frame, 4), id = single(e, 'id', frame.start, true)!;
            if (frame.kind === '+') {
                if (!markerPattern.test(id) || result.participants.some(p => p.marker === id)) fail(frame.start, 'неверный или повторный маркер собеседника');
                result.participants.push({...e, marker: id});
            } else {
                if (/[\p{White_Space}\p{Cc}]/u.test(id) || result.streamDefinitions.some(s => s.id === id)) fail(frame.start, 'неверный или повторный id потока');
                result.streamDefinitions.push({...e, id});
            }
            continue;
        }
        started = true;
        const prefix = senderPattern.exec(lines[frame.start]!.slice(2));
        if (!prefix) fail(frame.start, 'нужен маркер собеседника или :');
        const sender = prefix![1] === ':' ? undefined : prefix![1];
        if (sender && !result.participants.some(p => p.marker === sender)) fail(frame.start, `собеседник ${sender} не объявлен`);
        const node = byLine.get(frame.start)!;
        const props = properties(node.annotations);
        if (multi && props.some(p => p.name === 'content')) fail(frame.start, 'content сообщения нельзя смешивать с объявленными потоками');
        const streams: MessageStream[] = multi ? (frame.streams ?? []).map(f => {
            const e = entity(f, 8), stream = single(e, 'stream', f.start, true)!;
            if (!result.streamDefinitions.some(s => s.id === stream)) fail(f.start, `поток ${stream} не объявлен`);
            return {...e, stream};
        }) : [entity(frame, 4)];
        if (new Set(streams.map(s => s.stream)).size !== streams.length) fail(frame.start, 'повторное вхождение потока в сообщении');
        result.messages.push({properties: props, sender, streams, line: frame.start + 1, ...(!multi && streams[0]?.body !== undefined ? {body: streams[0].body} : {})});
    }
    return result;
}

export function streamValue(conversation: MessageConversation, message: ChatMessage, stream: MessageStream, name: 'mediaType' | 'inLanguage') {
    const definition = conversation.streamDefinitions.find(d => d.id === stream.stream);
    return messageValue(stream, name) ?? (definition && messageValue(definition, name)) ?? messageValue(message, name) ?? messageValue(conversation, name) ?? (name === 'mediaType' ? 'text/plain' : undefined);
}

const quoteTitle = (s: string) => s.replace(/[\\"]/g, '\\$&');
const renderProperty = (p: MessageProperty) => `[${p.md}](${p.url === undefined ? 'smdn:' : '<' + p.url.replace(/[\\<>]/g, '\\$&') + '>'} "${quoteTitle((p.url === undefined ? '' : 'smdn:') + p.name)}")`;
function contentLines(entity: MessageEntity, indent: number) {
    const props = entity.properties.filter(p => p.name !== 'content');
    if (entity.body === undefined) return {props, lines: [] as string[]};
    if (/[\r\0]/.test(entity.body)) {
        const literal = JSON.stringify(entity.body), fence = '`'.repeat(Math.max(0, ...[...literal.matchAll(/`+/g)].map(m => m[0].length)) + 1);
        const code = fence + (literal.startsWith('`') || literal.endsWith('`') ? ' ' + literal + ' ' : literal) + fence;
        return {props: [...props, {name: 'content', md: code, text: literal, literal}], lines: [] as string[]};
    }
    return {props, lines: ['', ...entity.body.split('\n').map(line => ' '.repeat(indent) + line)]};
}

/** Emits the format itself, not a platform JSON conversion. */
export function formatMessages(conversation: MessageConversation): string {
    const lines = ['# ' + markdownText(conversation.title.replace(/\r?\n/g, ' ')), ''];
    if (conversation.properties.length) lines.push(conversation.properties.map(renderProperty).join(' '), '');
    const declaration = (marker: string, e: MessageEntity) => {
        const {props, lines: body} = contentLines(e, 4);
        lines.push(marker + ' ' + props.map(renderProperty).join(' '), ...body, '');
    };
    for (const p of conversation.participants) declaration('+', {...p, properties: p.properties.some(v => v.name === 'id') ? p.properties : [messageProperty('id', p.marker), ...p.properties]});
    for (const d of conversation.streamDefinitions) declaration('*', {...d, properties: d.properties.some(v => v.name === 'id') ? d.properties : [messageProperty('id', d.id), ...d.properties]});
    for (const message of conversation.messages) {
        if (conversation.streamDefinitions.length) {
            lines.push('- ' + (message.sender ?? ':') + (message.properties.length ? ' ' + message.properties.map(renderProperty).join(' ') : ''), '');
            for (const stream of message.streams) {
                const {props, lines: body} = contentLines(stream, 8);
                const header = props.some(p => p.name === 'stream') ? props : [messageProperty('stream', stream.stream ?? ''), ...props];
                lines.push('    * ' + header.map(renderProperty).join(' '), ...body, '');
            }
        } else {
            const stream = message.streams[0] ?? {properties: [], body: message.body};
            const {props, lines: body} = contentLines({...stream, properties: message.properties}, 4);
            lines.push('- ' + (message.sender ?? ':') + (props.length ? ' ' + props.map(renderProperty).join(' ') : ''), ...body, '');
        }
    }
    const output = lines.join('\n');
    parseMessages(output);
    return output;
}
