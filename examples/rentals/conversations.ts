import {assertValid, interpretAnnotations, plainText} from 'smdn/ann';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {parseMessages, messageValue, streamValue, type MessageConversation, type MessageProperty, type MessageParticipant, type MessageStream, type ChatMessage} from '../cards/messages.js';
import {directoryOf, resolvePath, validatePath} from '../cards/paths.js';
import {pathUrl} from '../cards/address.js';
import {renderDocument} from '../cards/render.js';
import type {MarkdownInline, MarkdownBlock} from 'smdn/markdown';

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

function ownedMedia(file: string, value: string) {
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(value)) throw new Error('Медиа должно храниться в папке переписки');
    const path = validatePath(resolvePath(file, decodeURIComponent(value))), within = directoryOf(file);
    if (!path.startsWith(within + '/')) throw new Error('Медиа должно принадлежать папке переписки');
    return {path, within};
}

function imageIn(nodes: readonly MarkdownInline[]): string | undefined {
    for (const node of nodes) {
        if (node.type === 'image') return node.url;
        if ('inline' in node) {const image = imageIn(node.inline); if (image) return image;}
    }
}
function imageInBlocks(blocks: readonly MarkdownBlock[]): string | undefined {
    for (const block of blocks) {
        const image = 'inline' in block ? imageIn(block.inline) : imageInBlocks(block.children);
        if (image) return image;
    }
}
function avatar(person: MessageParticipant | undefined, file: string, label: string) {
    let image = '';
    const source = person && (messageValue(person, 'image') || (person.body && imageInBlocks(parseMarkdown(person.body).blocks)));
    if (source) try {
        const media = ownedMedia(file, source);
        image = `<img data-media-path="${e(media.path)}" data-media-root="${e(media.within)}" alt="${e(label)}" loading="lazy" decoding="async">`;
    } catch { /* The participant initials remain visible for unavailable avatars. */ }
    const initial = [...label.replace(/^[^\p{L}\p{N}]+/u, '')][0]?.toLocaleUpperCase('ru') || '•';
    return `<span class="conversation-avatar" aria-hidden="true">${image}<span>${e(initial)}</span></span>`;
}

function attachments(props: MessageProperty[], file: string) {
    const items = props.filter(p => p.name === 'attachment').flatMap(p => {
        const value = p.url ?? p.text, href = address(file, value), label = p.text || 'Вложение';
        if (!href) return [];
        const extension = value.split(/[?#]/)[0]!.split('.').at(-1)?.toLowerCase() || '';
        let media: ReturnType<typeof ownedMedia> | undefined;
        try {media = ownedMedia(file, value);} catch { /* External attachments remain explicit links. */ }
        if (media && /^(jpe?g|png|gif|webp|avif|svg)$/.test(extension)) return [`<a class="message-image" href="${e(href)}" aria-label="${e(label)}"><img data-media-path="${e(media.path)}" data-media-root="${e(media.within)}" alt="${e(label)}" loading="lazy" decoding="async"></a>`];
        if (media && /^(ogg|mp3|m4a|wav|opus|mp4|webm|mov)$/.test(extension)) {
            const type = /^(mp4|webm|mov)$/.test(extension) && !['voice', 'audio'].includes(messageValue({properties: props}, 'wa-type') || '') && !messageValue({properties: props}, 'wa-mimeType')?.startsWith('audio/') ? 'video' : 'audio';
            return [`<div class="message-player"><button type="button" data-play-media="${e(media.path)}" data-media-root="${e(media.within)}">▶ ${type === 'audio' ? 'Слушать' : 'Смотреть'} · ${e(label)}</button><${type} controls preload="none" hidden></${type}><a class="message-download" href="${e(href)}">Скачать</a></div>`];
        }
        return [`<a class="message-file" href="${e(href)}"><span aria-hidden="true">${e(extension.toUpperCase() || 'ФАЙЛ')}</span>${e(label)}</a>`];
    });
    return items.length ? `<div class="message-attachments" aria-label="Вложения">${items.join('')}</div>` : '';
}

function plainBody(source: string) {
    return source.split(/(https?:\/\/[^\s<>]+)/g).map((part, index) => {
        if (index % 2 === 0) return e(part);
        const url = part.replace(/[.,;!?]+$/, '');
        return `<a href="${e(url)}" target="_blank" rel="noopener noreferrer">${e(url)}</a>${e(part.slice(url.length))}`;
    }).join('');
}
function messageDate(conversation: MessageConversation, message: ChatMessage) {
    const value = messageValue(message, 'published') || messageValue(message, 'time-label') || messageValue(message, 'date') || '';
    const iso = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/.exec(value);
    let day = iso?.[1] || '', time = iso ? iso[2] || '' : value;
    const zone = messageValue(conversation, 'timeZone') || messageValue(conversation, 'time-zone');
    const date = new Date(value);
    if (zone && value.includes('T') && Number.isFinite(date.getTime())) try {
        const parts = new Intl.DateTimeFormat('sv-SE', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'}).formatToParts(date);
        const part = (type: string) => parts.find(p => p.type === type)?.value;
        day = `${part('year')}-${part('month')}-${part('day')}`; time = `${part('hour')}:${part('minute')}`;
    } catch { /* An unknown time zone does not change the recorded source clock. */ }
    const dayDate = new Date(day + 'T12:00:00Z');
    const label = day && Number.isFinite(dayDate.getTime()) ? new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC'}).format(dayDate) : '';
    return {value, day, time, label};
}

/** One message bubble owns its translations, revisions, attachments and metadata. */
export function renderConversation(conversation: MessageConversation, file: string, embedded = false): string {
    const people = new Map(conversation.participants.map(p => [p.marker, p]));
    const isOwn = (person: MessageParticipant | undefined) => !!person && ['self', 'user'].includes(messageValue(person, 'role') || '');
    const others = conversation.participants.filter(p => !isOwn(p));
    const peer = others.length === 1 ? others[0] : undefined;
    const title = peer && messageValue(peer, 'name') || conversation.title;
    const count = conversation.messages.length, word = ({one: 'сообщение', few: 'сообщения', many: 'сообщений'} as Record<string, string>)[new Intl.PluralRules('ru').select(count)] || 'сообщений';
    const platform = messageValue(conversation, 'platform');
    const participants = `<details class="conversation-information"><summary>О переписке</summary><div class="conversation-participants">${conversation.participants.map(p =>
        `<section><strong>${e(messageValue(p, 'name') || p.marker)}</strong>${p.body === undefined ? '' : markdownBody(p.body, file)}${metadata(p.properties, file)}</section>`).join('')}</div>${metadata(conversation.properties, file)}</details>`;
    const ids = new Map(conversation.messages.flatMap((m, i) => {const id = messageValue(m, 'id'); return id ? [[id, i] as const] : [];}));
    const anchor = (index: number) => `${embedded ? 'chat-' + [...file].reduce((hash, c) => (Math.imul(hash, 31) + c.codePointAt(0)!) >>> 0, 0).toString(36) + '-' : ''}message-${index + 1}`;
    let lastDay = '', lastSender: string | undefined;
    const messages = conversation.messages.map((message, index) => {
        const person = message.sender ? people.get(message.sender) : undefined, own = isOwn(person);
        const label = own ? 'Вы' : person ? messageValue(person, 'name') || person.marker : 'Системное сообщение';
        const date = messageDate(conversation, message), newDay = date.day && date.day !== lastDay;
        const separator = newDay ? `<div class="message-day" role="separator" aria-label="${e(date.label)}"><time datetime="${e(date.day)}">${e(date.label)}</time></div>` : '';
        const consecutive = !newDay && index > 0 && lastSender === message.sender;
        if (date.day) lastDay = date.day;
        lastSender = message.sender;
        const id = messageValue(message, 'id');
        const definition = (stream: MessageStream) => conversation.streamDefinitions.find(d => d.id === stream.stream);
        const streamLabel = (stream: MessageStream) => {const d = definition(stream); return d && messageValue(d, 'name') || stream.stream || 'Оригинал';};
        const primary = message.streams.find(s => s.stream === 'source') || message.streams.find(s => streamValue(conversation, message, s, 'inLanguage') !== 'ru') || message.streams[0];
        const translated = message.streams.find(s => s !== primary && streamValue(conversation, message, s, 'inLanguage') === 'ru' && (!definition(s) || !messageValue(definition(s)!, 'translationOf') || messageValue(definition(s)!, 'translationOf') === primary?.stream));
        const shown = translated?.body?.trim() ? translated : primary;
        const renderStream = (stream: MessageStream) => {
            const language = streamValue(conversation, message, stream, 'inLanguage');
            const format = streamValue(conversation, message, stream, 'mediaType');
            const body = stream.body === undefined ? '' : format === 'text/markdown' ? markdownBody(stream.body, file) : `<div class="message-text">${plainBody(stream.body)}</div>`;
            return `<section class="message-stream"${language ? ` lang="${e(language)}"` : ''} data-stream="${e(stream.stream || '')}">${body}${attachments(stream.properties, file)}${metadata(stream.properties.filter(p => !['stream', 'content', 'attachment'].includes(p.name)), file)}</section>`;
        };
        const streams = message.streams.filter(s => s !== shown && (s.body?.trim() || s.properties.some(p => p.name === 'attachment')) && !(s === primary && s.body?.trim() === shown?.body?.trim())).map(stream =>
            `<details class="message-alternative"><summary>${e(stream === primary ? 'Оригинал' : streamLabel(stream))}</summary>${renderStream(stream)}</details>`).join('');
        let quote: {text?: string; sender?: string} | undefined;
        try {quote = JSON.parse(messageValue(message, 'wa-quotedMessage') || 'null') || undefined;} catch { /* Unknown messenger metadata stays available in the details. */ }
        const reply = ids.get(messageValue(message, 'inReplyTo') || '');
        const replied = reply === undefined ? undefined : conversation.messages[reply];
        if (!quote && replied) quote = {sender: people.get(replied.sender || '') && messageValue(people.get(replied.sender || '')!, 'name'), text: replied.streams.find(s => s.stream === 'ru')?.body || replied.streams[0]?.body};
        const quoted = quote ? `<${reply === undefined ? 'div' : 'a'} class="message-reply"${reply === undefined ? '' : ` href="#${anchor(reply)}"`}><strong>${e(quote.sender || 'Ответ на сообщение')}</strong><span>${e((quote.text || '').slice(0, 180))}</span></${reply === undefined ? 'div' : 'a'}>` : '';
        const media = attachments(message.properties, file);
        const kind = messageValue(message, 'wa-type');
        const missing = messageValue(message, 'wa-mediaState') === 'not-saved' ? `<p class="message-media-note">${e(({video: 'Видео не сохранено', voice: 'Голосовое сообщение не сохранено', document: 'Документ не сохранён'} as Record<string, string>)[kind || ''] || 'Вложение не сохранено')}</p>` : '';
        const location = message.properties.find(p => p.name === 'location');
        const map = location?.url && /^https?:\/\//i.test(location.url) ? `<a class="message-location" href="${e(location.url)}" target="_blank" rel="noopener noreferrer">Открыть местоположение ↗</a>` : '';
        let reactions: string[] = [];
        try {const values: unknown = JSON.parse(messageValue(message, 'wa-reactions') || '[]'); if (Array.isArray(values)) reactions = values.filter((x): x is string => typeof x === 'string').map(x => /^reaction (.+)\. View reactions$/.exec(x)?.[1] || x);} catch {}
        const status = messageValue(message, 'wa-status'), statusLabel = ({read: 'Прочитано', delivered: 'Доставлено', sent: 'Отправлено'} as Record<string, string>)[status || ''];
        const details = metadata(message.properties.filter(p => !['attachment', 'content'].includes(p.name)), file).replace('<summary>Метаданные</summary>', '<summary aria-label="Данные сообщения" title="Данные сообщения">⋯</summary>');
        return `${separator}<article class="message-entry${own ? ' is-own' : ''}${!person ? ' is-system' : ''}${consecutive ? ' is-consecutive' : ''}" id="${anchor(index)}" aria-label="${e(label)}${date.time ? ', ' + e(date.time) : ''}"${id ? ` data-message-id="${e(id)}"` : ''}>${!own && person && !consecutive ? `<header class="message-author">${e(label)}</header>` : ''}${quoted}<div class="message-streams">${shown && (shown.body?.trim() || shown.properties.some(p => p.name === 'attachment')) ? renderStream(shown) : ''}${streams}</div>${media}${missing}${map}${reactions.length ? `<div class="message-reactions" aria-label="Реакции">${reactions.map(r => `<span>${e(r)}</span>`).join('')}</div>` : ''}<footer class="message-footer">${details}${date.time ? `<time${/^\d{4}-/.test(date.value) ? ` datetime="${e(date.value)}"` : ''}>${e(date.time)}</time>` : ''}${own && statusLabel ? `<span class="message-delivery${status === 'read' ? ' is-read' : ''}" aria-label="${statusLabel}" title="${statusLabel}">${status === 'sent' ? '✓' : '✓✓'}</span>` : ''}</footer></article>`;
    }).join('');
    return `<section class="messages-document${embedded ? ' is-embedded' : ''}" aria-label="Переписка"><header class="conversation-heading">${avatar(peer, file, title)}<div><${embedded ? 'h3' : 'h1'}>${e(title)}</${embedded ? 'h3' : 'h1'}><p>${platform ? e(platform) + ' · ' : ''}${count} ${word}</p></div></header>${participants}<div class="message-timeline">${messages || '<p class="conversation-empty">В этой переписке пока нет сохранённых сообщений.</p>'}</div></section>`;
}

export function renderMessagesFile(source: string, file: string, embedded = false) {
    return renderConversation(parseMessages(source), file, embedded);
}
