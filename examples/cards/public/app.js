import {Workspace, SaveConflict} from '../workspace.ts';
import {openFileStore} from '../storage.ts';
import {Resources} from '../resources.ts';

const $ = selector => document.querySelector(selector);
const documentView = $('#document-content');
const documentScroll = $('#document-scroll');
const inspectorScroll = $('#inspector-scroll');
const search = $('#search');
const editor = $('#markdown-editor');
let currentFile = new URLSearchParams(location.search).get('file') ?? '';
const fileUrl = file => {
    const url = new URL('./index.html', location.href);
    url.searchParams.set('file', file);
    return url.pathname + url.search;
};
const linkFile = link => new URL(link.href).searchParams.get('file');
// Storage configuration is a file too; local and static hosting use the same UI.
let store;
try { store = await openFileStore(new URL('./storage.json', location.href)); }
catch (error) {
    $('#error').hidden = false;
    $('#error').textContent = `Не удалось открыть хранилище: ${error.message}`;
    throw error;
}
const workspace = new Workspace(store);
const resources = new Resources(store);
let sourceObjectUrl;
let sourceVersion;
$('#workspace-name').href = new URL(store.readOnly ? './index.html' : './files/', location.href).href;

function hydrate(container) {
    for (const link of container.querySelectorAll('a[href]')) {
        const href = link.getAttribute('href');
        if (!href.startsWith('/') || href.startsWith('//')) continue;
        const target = new URL(href, location.origin);
        let path;
        try { path = decodeURIComponent(target.pathname.slice(1)); }
        catch { link.title = 'Некорректное кодирование пути'; continue; }
        if (/\.md$/i.test(path)) link.href = fileUrl(path) + target.hash;
        else void resources.url(path).then(url => { if (link.isConnected) link.href = url; }, () => {});
    }
    for (const image of container.querySelectorAll('img[data-media-path]')) {
        void resources.url(image.dataset.mediaPath, image.dataset.mediaRoot).then(url => {
            if (image.isConnected) image.src = url;
        }, error => {
            const media = image.closest('.card-media');
            media.classList.add('is-missing');
            media.title = `Не удалось загрузить фото: ${error.message}`;
        });
    }
}
window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    resources.dispose();
    if (sourceObjectUrl) URL.revokeObjectURL(sourceObjectUrl);
});
let cards = [];
let byId = new Map();
let selectedId;
let currentDocument;
let fileError = '';
let navigationError = '';
let matches = [];
let toastTimer;
let viewMode = 'render';
let latestSnapshot;
let editorReady = false;
let baseText = '';
let baseRevision = null;
let lineEnding = '\n';
let saving = false;
let saveError = '';
let previewError = '';
let renderedText;
let previewTimer;
let previewSequence = 0;
let editorCardId;
const normalizeText = text => (text ?? '').replace(/\r\n|\r/g, '\n');
const isDirty = () => editorReady && editor.value !== baseText;
const hasConflict = () => editorReady && latestSnapshot?.sourceRevision !== baseRevision;

// Image errors do not bubble. Capture also covers asynchronously inserted previews.
document.addEventListener('error', event => {
    if (!(event.target instanceof HTMLImageElement)) return;
    const media = event.target.closest('.card-media');
    if (!media) return;
    media.classList.add('is-missing');
    media.title = `Не удалось загрузить фото: ${event.target.alt || 'Фото'}`;
}, true);

function node(tag, className, text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
}

function showError() {
    const message = [previewError || fileError, navigationError].filter(Boolean).join('\n');
    $('#error').hidden = !message;
    $('#error').textContent = message;
}

function notify(message) {
    clearTimeout(toastTimer);
    $('#toast').textContent = message;
    $('#toast').hidden = false;
    toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 2200);
}

function relations(container, items) {
    container.replaceChildren();
    if (!items.length) {
        container.append(node('p', 'relations-empty', 'Пока нет связей'));
        return;
    }
    const groups = new Map();
    for (const item of items) {
        const group = groups.get(item.type) ?? [];
        if (!group.some(existing => existing.target === item.target)) group.push(item);
        groups.set(item.type, group);
    }
    for (const [type, group] of groups) {
        container.append(node('div', 'relation-type', type.replaceAll('-', ' ')));
        for (const item of group) {
            const link = node(item.targetId ? 'a' : 'span', 'relation-link' + (item.error ? ' missing' : ''), item.target);
            if (item.targetId) {
                link.href = item.targetUrl ?? byId.get(item.targetId).url;
                link.dataset.cardTarget = item.targetId;
            }
            if (item.error) { link.title = item.error; link.append(node('small', '', 'Карточка недоступна')); }
            else if (item.label && item.label !== item.target) link.append(node('small', '', item.label));
            if (item.inherited) {
                const note = node('small', 'inherited-note', 'Унаследовано');
                note.title = item.inheritedFrom ?? '';
                link.append(note);
            }
            container.append(link);
        }
    }
}

function selectCard(id, {scroll = false, focus = false, force = false} = {}) {
    const card = byId.get(id);
    const details = card?.inspector ?? card;
    const changed = selectedId !== card?.id;
    if (!changed && !force && !scroll && !focus) return;
    selectedId = card?.id;
    for (const element of documentView.querySelectorAll('[data-card-id]')) {
        const selected = element.dataset.cardId === selectedId;
        element.classList.toggle('is-active', selected);
        if (selected) element.setAttribute('aria-current', 'true');
        else element.removeAttribute('aria-current');
    }
    $('#selection-empty').hidden = !!card;
    $('#card-view').hidden = !card;
    document.title = card ? `${card.name} · Карточки` : 'Документ и карточки · SMdN';
    if (!card) return;
    if (changed) inspectorScroll.scrollTop = 0;
    $('#card-name').textContent = details.name;
    $('#card-position').textContent = `${cards.indexOf(card) + 1} / ${cards.length}`;
    $('#card-line').textContent = `Строка ${card.line}`;
    $('#card-link-count').textContent = `Связей: ${details.relations.length}`;
    const sourceLink = $('#card-source');
    sourceLink.hidden = !card.inspector;
    if (card.inspector) sourceLink.href = details.url;
    // Markdown is rendered in the browser with raw HTML escaped.
    $('#card-body').innerHTML = details.html;
    if (card.use?.error) $('#card-body').prepend(node('p', 'missing-reference', card.use.error));
    const incoming = details.incoming ?? cards.filter(source => !source.use).flatMap(source => source.relations.filter(relation => !relation.targetUrl && relation.targetId === card.id).map(relation => ({
        target: source.name, targetId: source.id, type: relation.type, label: relation.label,
        inherited: relation.inherited, inheritedFrom: relation.inheritedFrom,
    })));
    relations($('#outgoing'), details.relations);
    relations($('#incoming'), incoming);
    hydrate($('#card-view'));
    $('#relations-count').textContent = String(details.relations.length + incoming.length);
    if (viewMode === 'markdown') {
        if ((scroll || focus) && renderedText === editor.value) revealInEditor(card, focus);
    } else {
        const target = document.getElementById(card.id);
        if (scroll) target?.scrollIntoView({block: 'nearest'});
        if (focus) target?.focus({preventScroll: true});
    }
}

function cardAt(target) {
    const element = target instanceof Element ? target : target?.parentElement;
    const item = element?.closest('[data-card-id]');
    if (item && documentView.contains(item)) return item.dataset.cardId;
    const link = element?.closest('a[data-card-target]');
    if (link && documentView.contains(link) && linkFile(link) === currentFile) return link.dataset.cardTarget;
}

documentView.addEventListener('pointerover', event => {
    if (event.pointerType === 'touch' || event.buttons) return;
    const id = cardAt(event.target);
    if (id) selectCard(id);
});
documentView.addEventListener('focusin', event => {
    const id = cardAt(event.target);
    if (id) selectCard(id);
});
documentView.addEventListener('click', event => {
    const id = cardAt(event.target);
    if (id) selectCard(id);
});
document.addEventListener('selectionchange', () => {
    const selection = document.getSelection();
    if (!selection?.focusNode || !documentView.contains(selection.focusNode)) return;
    const id = cardAt(selection.focusNode);
    if (id) selectCard(id);
});
documentView.addEventListener('keydown', event => {
    if (!event.target.matches('[data-card-id]') || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const index = cards.findIndex(card => card.id === event.target.dataset.cardId);
    const next = cards[Math.max(0, Math.min(cards.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
    if (next) selectCard(next.id, {scroll: true, focus: true});
});

function navigationTarget() {
    navigationError = '';
    if (!location.hash) return;
    let name;
    try { name = decodeURIComponent(location.hash.slice(1)); }
    catch { navigationError = 'В адресе карточки некорректное кодирование.'; return; }
    const card = cards.find(card => card.name === name && !card.use) ?? cards.find(card => card.name === name);
    if (!card) navigationError = `Карточка «${name}» не найдена в ${currentFile}.`;
    return card?.id;
}

function navigateToHash() {
    const id = navigationTarget();
    showError();
    if (id) selectCard(id, {scroll: true, focus: true});
}

document.addEventListener('click', event => {
    const link = event.target.closest('a[data-card-target]');
    if (!link || event.button || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    const occurrence = byId.get(link.closest('[data-card-id]')?.dataset.cardId);
    if (occurrence?.use?.targetId === link.dataset.cardTarget && occurrence.url === '/' + (linkFile(link) ?? '').split('/').map(encodeURIComponent).join('/') + link.hash) {
        event.preventDefault();
        selectCard(occurrence.id);
        return;
    }
    if (linkFile(link) !== currentFile) return;
    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, '', link.pathname + link.search + link.hash);
    navigateToHash();
});
window.addEventListener('hashchange', navigateToHash);

function updateSearch() {
    const query = search.value.trim().toLocaleLowerCase();
    matches = query ? cards.filter(card => (card.name + '\n' + card.text + '\n' + (card.inspector?.text ?? '') + '\n' + (card.inspector?.category ?? card.category ?? '')).toLocaleLowerCase().includes(query)) : [];
    const ids = new Set(matches.map(card => card.id));
    for (const item of documentView.querySelectorAll('[data-card-id]')) item.classList.toggle('is-match', ids.has(item.dataset.cardId));
    $('#search-count').textContent = query ? matches.length ? `Совпадений: ${matches.length}` : 'Не найдено' : '';
    $('#previous-match').disabled = $('#next-match').disabled = !matches.length;
}

function nextMatch(direction) {
    if (!matches.length) return;
    const current = matches.findIndex(card => card.id === selectedId);
    const index = current < 0 ? direction > 0 ? 0 : matches.length - 1 : (current + direction + matches.length) % matches.length;
    selectCard(matches[index].id, {scroll: true});
}

search.addEventListener('input', updateSearch);
search.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    nextMatch(event.shiftKey ? -1 : 1);
});
$('#previous-match').addEventListener('click', () => nextMatch(-1));
$('#next-match').addEventListener('click', () => nextMatch(1));
$('#copy-link').addEventListener('click', async () => {
    const card = byId.get(selectedId);
    if (!card) return;
    try {
        const name = card.name.replace(/[\\[\]`*_<>]/g, '\\$&');
        await navigator.clipboard.writeText(`[${name}](smdn-ref:)`);
        notify('Ссылка на карточку скопирована');
    } catch { notify('Не удалось скопировать ссылку'); }
});

function showSnapshot(snapshot) {
    const available = [...new Set([...snapshot.files, snapshot.file])];
    const picker = $('#file-name');
    if (JSON.stringify([...picker.options].map(option => option.value)) !== JSON.stringify(available)) {
        picker.replaceChildren(...available.map(file => {
            const option = node('option', '', file);
            option.value = file;
            return option;
        }));
    }
    picker.value = snapshot.file;
    picker.disabled = false;
    if (sourceVersion !== snapshot.sourceRevision || !sourceObjectUrl) {
        if (sourceObjectUrl) URL.revokeObjectURL(sourceObjectUrl);
        sourceObjectUrl = URL.createObjectURL(new Blob([snapshot.source ?? ''], {type: 'text/plain; charset=utf-8'}));
        sourceVersion = snapshot.sourceRevision;
        $('.source-link').href = sourceObjectUrl;
    }
    $('#workspace-name').textContent = snapshot.workspace;
    fileError = snapshot.error ? `${snapshot.error}\n${snapshot.cards.length ? 'Показано последнее корректное состояние файла.' : 'Исправьте файл — документ появится автоматически.'}` : '';
    if (snapshot.updatedAt) $('#updated-at').textContent = 'Обновлено в ' + new Date(snapshot.updatedAt).toLocaleTimeString('ru-RU');
}

function applyDocument(snapshot) {
    // A sibling can change resolved links without changing this source's revision.
    const version = JSON.stringify([snapshot.revision, snapshot.documentHtml, snapshot.cards]);
    if (version !== currentDocument) {
        const initial = currentDocument === undefined;
        const scroll = documentScroll.scrollTop;
        const inspectorPosition = inspectorScroll.scrollTop;
        const previousId = selectedId;
        const documentHadFocus = documentView.contains(document.activeElement);
        currentDocument = version;
        cards = snapshot.cards;
        byId = new Map(cards.map(card => [card.id, card]));
        documentView.innerHTML = snapshot.documentHtml ?? '';
        hydrate(documentView);
        documentScroll.scrollTop = scroll;
        $('#empty').hidden = !!snapshot.documentHtml;
        $('#total').textContent = String(cards.length);
        updateSearch();
        const hashTarget = navigationTarget();
        const selection = byId.has(previousId) ? previousId : hashTarget;
        selectCard(selection, {force: true, focus: documentHadFocus});
        if (selection === previousId) inspectorScroll.scrollTop = inspectorPosition;
        if (initial) navigateToHash();
    }
    showError();
}

function cancelPreview() {
    clearTimeout(previewTimer);
    previewSequence++;
}

function updateEditorStatus() {
    const dirty = isDirty();
    const conflict = hasConflict();
    $('#save-document').disabled = store.readOnly || !editorReady || !dirty || saving || conflict;
    $('#save-status').textContent = store.readOnly ? 'Только чтение' : saving ? 'Сохраняем…' : dirty ? 'Не сохранено' : 'Нет изменений';
    $('#save-status').dataset.dirty = String(dirty);
    const message = saveError || (conflict ? 'Файл изменён извне. Текст в редакторе сохранён; можно загрузить версию с диска.' : '');
    $('#editor-notice').hidden = !message;
    $('#editor-message').textContent = message;
    $('#reload-source').hidden = !conflict;
    $('#reload-source').disabled = saving;
}

function replaceEditor(snapshot) {
    const position = editor.selectionStart;
    const end = editor.selectionEnd;
    const scroll = editor.scrollTop;
    baseText = normalizeText(snapshot.source);
    baseRevision = snapshot.sourceRevision;
    lineEnding = snapshot.source?.match(/\r\n|\r|\n/)?.[0] ?? '\n';
    editor.value = baseText;
    editor.setSelectionRange(Math.min(position, baseText.length), Math.min(end, baseText.length));
    editor.scrollTop = scroll;
    editor.disabled = false;
    editor.readOnly = !!store.readOnly;
    editorReady = true;
    saveError = previewError = '';
    cancelPreview();
}

function receiveSnapshot(snapshot) {
    if (snapshot.file !== currentFile) return;
    latestSnapshot = snapshot;
    showSnapshot(snapshot);
    if (!editorReady) replaceEditor(snapshot);
    else if (snapshot.sourceRevision !== baseRevision && snapshot.source !== null) {
        if (normalizeText(snapshot.source) === editor.value) {
            // A polling read may observe a save before the UI receives its result.
            baseText = editor.value;
            baseRevision = snapshot.sourceRevision;
            lineEnding = snapshot.source.match(/\r\n|\r|\n/)?.[0] ?? '\n';
            saveError = '';
        } else if (!isDirty() && !saving) replaceEditor(snapshot);
    }
    if (!isDirty()) {
        cancelPreview();
        previewError = '';
        renderedText = snapshot.revision === snapshot.sourceRevision ? normalizeText(snapshot.source) : undefined;
        applyDocument(snapshot);
        if (viewMode === 'markdown') updateEditorSelection();
    } else if (!saving) void updatePreview();
    updateEditorStatus();
    showError();
}

async function updatePreview() {
    cancelPreview();
    if (!editorReady) return;
    if (!isDirty()) {
        receiveSnapshot(latestSnapshot);
        return;
    }
    const sequence = previewSequence;
    const text = editor.value;
    try {
        const result = workspace.preview(currentFile, text);
        if (sequence !== previewSequence || text !== editor.value) return;
        previewError = '';
        renderedText = text;
        applyDocument(result);
        if (viewMode === 'markdown') updateEditorSelection();
    } catch (error) {
        if (sequence !== previewSequence || text !== editor.value || error.name === 'AbortError') return;
        renderedText = undefined;
        previewError = `Черновик: ${error.message}\nПоказан последний корректный рендер. Текст можно исправить в редакторе.`;
        if (viewMode === 'markdown') selectCard(undefined);
        showError();
    }
}

function updateEditorSelection() {
    const offset = editor.selectionDirection === 'backward' ? editor.selectionStart : editor.selectionEnd;
    const before = editor.value.slice(0, offset);
    const line = before.split('\n').length;
    const column = offset - before.lastIndexOf('\n');
    $('#editor-position').textContent = `Строка ${line}, столбец ${column}`;
    if (viewMode !== 'markdown' || renderedText !== editor.value) return;
    const card = cards.findLast(card => card.line <= line && line <= card.endLine);
    editorCardId = card?.id;
    selectCard(editorCardId);
}

function revealInEditor(card, focus) {
    const lines = editor.value.split('\n');
    const offset = lines.slice(0, card.line - 1).reduce((total, line) => total + line.length + 1, 0);
    editor.setSelectionRange(offset, offset);
    if (focus) editor.focus({preventScroll: true});
    const lineHeight = parseFloat(getComputedStyle(editor).lineHeight);
    editor.scrollTop = Math.max(0, (card.line - 1) * lineHeight - editor.clientHeight / 3);
    editor.scrollLeft = 0;
    updateEditorSelection();
}

function setView(mode, focusEditor = false) {
    viewMode = mode;
    for (const name of ['render', 'markdown']) {
        const active = name === mode;
        $('#' + name + '-tab').setAttribute('aria-selected', String(active));
        $('#' + name + '-tab').tabIndex = active ? 0 : -1;
        $('#' + name + '-panel').hidden = !active;
    }
    $('#inspector-hint').textContent = mode === 'markdown' ? 'Под курсором' : 'Под указателем';
    if (mode === 'markdown') {
        const card = byId.get(selectedId);
        if (card && editorCardId !== selectedId && renderedText === editor.value) revealInEditor(card, false);
        if (focusEditor) editor.focus({preventScroll: true});
        updateEditorSelection();
    }
    if (isDirty()) void updatePreview();
}

for (const mode of ['render', 'markdown']) {
    $('#' + mode + '-tab').addEventListener('click', () => setView(mode, mode === 'markdown'));
    $('#' + mode + '-tab').addEventListener('keydown', event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        const next = event.key === 'Home' ? 'render' : event.key === 'End' ? 'markdown' : mode === 'render' ? 'markdown' : 'render';
        setView(next);
        $('#' + next + '-tab').focus();
    });
}

editor.addEventListener('input', () => {
    saveError = '';
    if (hasConflict() && latestSnapshot.source !== null && normalizeText(latestSnapshot.source) === editor.value) {
        receiveSnapshot(latestSnapshot);
        return;
    }
    updateEditorStatus();
    updateEditorSelection();
    cancelPreview();
    previewTimer = setTimeout(() => { void updatePreview(); }, 200);
});
for (const event of ['click', 'keyup', 'select', 'selectionchange']) editor.addEventListener(event, updateEditorSelection);

async function saveDocument() {
    if (store.readOnly || !isDirty() || saving || hasConflict()) return;
    const text = editor.value;
    const source = text.replace(/\n/g, lineEnding);
    saving = true;
    saveError = '';
    updateEditorStatus();
    try {
        const result = await workspace.save(currentFile, source, baseRevision);
        baseText = text;
        baseRevision = result.sourceRevision;
        receiveSnapshot(result);
        notify('Файл сохранён');
    } catch (error) {
        if (error instanceof SaveConflict) receiveSnapshot(error.snapshot);
        saveError = error.message;
    }
    finally {
        saving = false;
        updateEditorStatus();
    }
}

$('#save-document').addEventListener('click', () => { void saveDocument(); });
$('#reload-source').addEventListener('click', async () => {
    if (saving) return;
    try {
        const snapshot = await workspace.refresh(currentFile);
        replaceEditor(snapshot);
        receiveSnapshot(snapshot);
    } catch (error) { saveError = error.message; updateEditorStatus(); }
});
document.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's' && (viewMode === 'markdown' || isDirty())) {
        event.preventDefault();
        void saveDocument();
    }
});
window.addEventListener('beforeunload', event => {
    if (!isDirty()) return;
    event.preventDefault();
    event.returnValue = '';
});

$('#file-name').addEventListener('change', event => {
    const file = event.target.value;
    event.target.value = currentFile;
    if (file !== currentFile) location.assign(fileUrl(file));
});

let refreshing;
function refreshWorkspace() {
    if (refreshing) return refreshing;
    refreshing = workspace.refresh(currentFile || undefined).then(snapshot => {
        if (!currentFile) {
            currentFile = snapshot.file;
            history.replaceState(null, '', fileUrl(currentFile) + location.hash);
        }
        receiveSnapshot(snapshot);
        $('#connection').dataset.state = 'online';
        $('#connection span').textContent = store.readOnly ? 'Пример загружен' : 'Следим за файлами';
    }).catch(error => {
        $('#connection').dataset.state = 'offline';
        $('#connection span').textContent = 'Восстанавливаем связь';
        if (!latestSnapshot) {
            fileError = `Не удалось открыть файлы: ${error.message}`;
            showError();
        }
    }).finally(() => { refreshing = undefined; });
    return refreshing;
}
async function poll() {
    await refreshWorkspace();
    if (!store.readOnly) setTimeout(poll, 600);
}
if (!store.readOnly) window.addEventListener('focus', refreshWorkspace);
void poll();
