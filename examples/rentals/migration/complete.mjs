import {readFile, writeFile, readdir} from 'node:fs/promises';
import {resolve, relative} from 'node:path';
import {parseMarkdown} from 'smdn/adapters/markdown-it';
import {interpretAnnotations, plainText} from 'smdn/ann';
import {sourceState, property, descriptionDiff} from './history.mjs';
import MarkdownIt from 'markdown-it';

const markdown = new MarkdownIt('commonmark');
const norm = value => markdown.utils.unescapeAll(String(value ?? '')).replace(/^\s*(?:>\s*)+/gm, '').replace(/\s+/g, ' ').trim();
const dateOf = (data, path) => {
    const date = data.observed_at ?? data.status?.updated_at ?? data.last_observed_at ?? /\d{4}-\d{2}-\d{2}/.exec(path)?.[0] ?? data.archived_at;
    return date && Number.isFinite(Date.parse(date)) ? date.length === 10 ? date : new Date(date).toISOString() : new Date().toISOString().slice(0, 10);
};

/** Global before/maintenance backups contain additional metadata and older
 * registry revisions. Preserve their domain facts and verbatim conversations,
 * rather than relying on the latest registry or on links to old JSON files. */
export async function preserveStructuredBackups({archiveRoot, output, files, canonical, documents}) {
    const cards = new Map(), pending = [], seenMessages = new Set();
    async function readCard(file) {
        const source = await readFile(resolve(output, file), 'utf8'), properties = new Map();
        for (const annotation of interpretAnnotations(parseMarkdown(source)).annotations) {
            const values = properties.get(annotation.name) ?? new Set();
            values.add(norm(plainText(annotation))); properties.set(annotation.name, values);
        }
        const corpus = norm(source);
        return {file, source, properties, corpus, original: corpus};
    }
    for (const file of (await readdir(resolve(output, 'listings'))).filter(name => name.endsWith('.md'))) cards.set(file.slice(0, -3), await readCard('listings/' + file));
    const general = await readCard('index.md');
    let metadataStates = 0, registryRevisions = 0, messageObservations = 0, addedProperties = 0, addedMessages = 0;
    function facts(data, target, path) {
        const properties = {}, body = [];
        for (const [key, value] of Object.entries(sourceState(data, true))) {
            if (key === 'photos' || value === undefined || value === null || typeof value === 'object') continue;
            const known = target.properties.get(key) ?? new Set(), clean = norm(value);
            if (known.has(clean)) continue;
            known.add(clean); target.properties.set(key, known); addedProperties++;
            if (key === 'title' && !clean) (properties.unset ??= []).push(key);
            else properties[key] = value;
            target.corpus += '\n' + clean;
            if (key === 'description') body.push('Сохранившийся вариант описания:', '', ...descriptionDiff('', value), '');
        }
        function prose(value, path) {
            if (Array.isArray(value)) { value.forEach((value, i) => prose(value, path + ' · ' + (i + 1))); return; }
            if (value && typeof value === 'object') {
                for (const [key, child] of Object.entries(value)) {
                    if (/^(?:sha256|sha1|md5|method|mime_type|message_id|current_search_attrs)$/.test(key)) continue;
                    prose(child, path ? path + ' · ' + key : key);
                }
                return;
            }
            if (typeof value !== 'string' || value.length <= 80 && !/^https?:/.test(value)) return;
            const clean = norm(value);
            if (!clean || target.corpus.includes(clean)) return;
            target.corpus += '\n' + clean;
            body.push('> **' + path.replaceAll('_', ' ') + ':**', ...String(value).split('\n').map(line => '> ' + line), '');
        }
        prose(data, '');
        if (Object.keys(properties).length || body.length) pending.push({target, date: dateOf(data, path), path, properties, body});
    }
    for (const file of files) {
        const path = relative(archiveRoot, file), name = path.split('/').at(-1);
        if (name.endsWith('.json') && name.includes('metadata')) {
            const data = JSON.parse(await readFile(file, 'utf8'));
            metadataStates++; facts(data, cards.get(canonical(data.id)) ?? general, path);
        }
        if (name.endsWith('.json') && name.includes('apartments')) {
            const registry = JSON.parse(await readFile(file, 'utf8'));
            if (!Array.isArray(registry.apartments)) continue;
            registryRevisions++;
            for (const apartment of registry.apartments) {
                const members = [...new Set((apartment.listing_ids ?? []).map(canonical))].map(id => cards.get(id)).filter(Boolean);
                const target = members[0] ?? general;
                facts(apartment, target, path);
                for (const chat of apartment.communication_review?.chats ?? []) for (const message of chat.messages ?? []) {
                    messageObservations++;
                    if (!message.text?.trim()) continue;
                    const signature = JSON.stringify([target.file, chat.contact, message.header, message.from_me, message.text]);
                    if (seenMessages.has(signature)) continue;
                    seenMessages.add(signature);
                    if ((members.length ? members : [general]).some(member => member.original.includes(norm(message.text)) && member.original.includes(norm(message.header)))) continue;
                    addedMessages++;
                    const speaker = message.from_me === true ? ' · Мы' : message.from_me === false ? ' · Собеседник' : '';
                    pending.push({target, date: dateOf(apartment, path), path, properties: {}, body: [
                        'Переписка · ' + String(chat.contact ?? ''), '', String(message.header ?? '') + speaker, '',
                        ...String(message.text).split('\n').map(line => '> ' + line), '',
                    ]});
                }
            }
        }
    }
    pending.sort((a, b) => Date.parse(a.date) - Date.parse(b.date));
    const grouped = new Map();
    for (const record of pending) {
        const values = grouped.get(record.target) ?? [];
        values.push(record); grouped.set(record.target, values);
    }
    for (const [target, records] of grouped) {
        let source = target.source.trimEnd() + '\n\n  ## Дополнительная история из сохранённых записей\n\n';
        for (const record of records) {
            const fields = [property('type', 'update'), property('date', record.date), property('source-record', record.path),
                ...Object.entries(record.properties).flatMap(([key, value]) => (Array.isArray(value) ? value : [value]).map(value => property(key, value)))];
            source += '  - UPD ' + fields.join(' ') + '\n\n' + record.body.map(line => '    ' + line).join('\n') + '\n\n';
        }
        await writeFile(resolve(output, target.file), documents ? await documents.card(source, target.file) : source);
    }
    return {metadataStates, registryRevisions, messageObservations, addedProperties, addedMessages, addedUpdates: pending.length};
}
