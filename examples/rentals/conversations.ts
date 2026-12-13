import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {parseMessages, messageValue, streamValue, type MessageConversation, type MessageProperty} from '../cards/messages.js';
import {directoryOf, resolvePath, validatePath} from '../cards/paths.js';
import {pathUrl} from '../cards/address.js';
import {renderDocument} from '../cards/render.js';

export const isMessagesFile = (file: string) => /^communications\/[^/]+\/messages\.md$/.test(file);
export interface ConversationReference {file: string; label: string}
export interface ConversationSummary extends ConversationReference {messages: number; translated: number}
const e = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]!));

/** A correspondence link is a file reference, never a rental-card relationship. */
export function correspondenceReferences(source: string, file: string): ConversationReference[] {
    const annotations = assertValid(interpretAnnotations(parseMarkdown(source))).annotations;
    const refs = new Map<string, ConversationReference>();
    for (const a of annotations) {
        if (a.name !== 'correspondence' || a.url === undefined) continue;
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(a.url)) continue;
        const path = validatePath(resolvePath(file, decodeURIComponent(a.url.split('#')[0]!)));
        // Existing notes and external chat links remain ordinary links; JSON is never loaded here.
        if (!isMessagesFile(path)) continue;
        refs.set(path, {file: path, label: plainText(a)});
    }
    return [...refs.values()];
}

export function conversationSummary(conversation: MessageConversation, file: string): ConversationSummary {
    return {file, label: conversation.title, messages: conversation.messages.length,
        translated: conversation.messages.filter(message => message.streams.some(s => streamValue(conversation, message, s, 'inLanguage') === 'ru' && s.body !== undefined)).length};
}

function address(file: string, value: string): string | undefined {
    if (/^https?:\/\//i.test(value)) return value;
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) return undefined;
    try {return pathUrl(validatePath(resolvePath(file, decodeURIComponent(value))));} catch {return undefined;}
}

function metadata(props: MessageProperty[], file: string): string {
    if (!props.length) return '';
    return `<details class="message-metadata"><summary>Метаданные</summary><dl>${props.map(p => {
        const href = p.url === undefined ? undefined : address(file, p.url);
        return `<dt>${e(p.name)}</dt><dd>${href ? `<a href="${e(href)}">${e(p.text)}</a>` : `<span>${e(p.text)}</span>`}</dd>`;
    }).join('')}</dl></details>`;
}

function markdownBody(source: string, file: string) {
    const markdown = parseMarkdown(source);
    return renderDocument(source, markdown.definitions, [], [], file, (_file, _owner, value) => {
        if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) throw new Error('Изображение должно храниться в workspace');
        const path = validatePath(resolvePath(file, decodeURIComponent(value)));
        const within = directoryOf(file);
        if (!path.startsWith(within + '/')) throw new Error('Изображение должно принадлежать папке переписки');
        return {path, within};
    });
}

function attachments(props: MessageProperty[], file: string) {
    const items = props.filter(p => p.name === 'attachment').flatMap(p => {
        const href = address(file, p.url ?? p.text);
        return href ? [`<a href="${e(href)}">${e(p.text || 'Вложение')}</a>`] : [];
    });
    return items.length ? `<nav class="message-attachments" aria-label="Вложения">${items.join('')}</nav>` : '';
}

/** The same renderer serves an opened file and a lazily expanded apartment conversation. */
export function renderConversation(conversation: MessageConversation, file: string, embedded = false): string {
    const people = new Map(conversation.participants.map(p => [p.marker, p]));
    const participants = `<details class="conversation-participants"><summary>Собеседники · ${people.size}</summary><div>${conversation.participants.map(p =>
        `<section><strong>${e(messageValue(p, 'name') || p.marker)}</strong>${p.body === undefined ? '' : markdownBody(p.body, file)}${metadata(p.properties, file)}</section>`).join('')}</div></details>`;
    const messages = conversation.messages.map((message, index) => {
        const person = message.sender ? people.get(message.sender) : undefined;
        const label = person ? messageValue(person, 'name') || person.marker : 'Системное сообщение';
        const date = messageValue(message, 'published') || messageValue(message, 'time-label') || messageValue(message, 'date') || '';
        const id = messageValue(message, 'id');
        const streams = message.streams.map(stream => {
            const declaration = conversation.streamDefinitions.find(d => d.id === stream.stream);
            const language = streamValue(conversation, message, stream, 'inLanguage');
            const name = declaration && messageValue(declaration, 'name') || stream.stream || 'Оригинал';
            const format = streamValue(conversation, message, stream, 'mediaType');
            const body = stream.body === undefined ? '' : format === 'text/markdown' ? markdownBody(stream.body, file) : `<div class="message-text">${e(stream.body)}</div>`;
            return `<section class="message-stream"${language ? ` lang="${e(language)}"` : ''} data-stream="${e(stream.stream || '')}"><h4>${e(name)}</h4>${body}${attachments(stream.properties, file)}${metadata(stream.properties.filter(p => !['stream', 'content', 'attachment'].includes(p.name)), file)}</section>`;
        }).join('');
        return `<article class="message-entry${person && ['self', 'user'].includes(messageValue(person, 'role') || '') ? ' is-own' : ''}" id="message-${index + 1}"${id ? ` data-message-id="${e(id)}"` : ''}><header><strong>${e(label)}</strong>${date ? `<time>${e(date)}</time>` : ''}</header><div class="message-streams">${streams}</div>${attachments(message.properties, file)}${metadata(message.properties.filter(p => !['attachment', 'content'].includes(p.name)), file)}</article>`;
    }).join('');
    return `<section class="messages-document">${embedded ? '' : `<h1>${e(conversation.title)}</h1>`}<p class="conversation-count">Сообщений: ${conversation.messages.length}</p>${participants}${metadata(conversation.properties, file)}<div class="message-timeline">${messages}</div></section>`;
}

export function renderMessagesFile(source: string, file: string, embedded = false) {
    return renderConversation(parseMessages(source), file, embedded);
}
