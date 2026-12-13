import {openFileStore, StorageError, type FileStore} from '../cards/storage.js';
import {Resources} from '../cards/resources.js';
import {DriveAuth} from '../cards/drive-auth.js';
import {DriveClient, DriveFileStore, driveFolderLocation} from '../cards/drive.js';
import {chooseDriveFolder} from '../cards/drive-picker.js';
import {validatePath} from '../cards/paths.js';
import {RentalWorkspace} from './workspace.js';
import {parseRental, isRentalFile} from './model.js';
import {parseDocument} from './documents.js';
import {cardProperties} from './profile.js';
import {ArchiveFileStore} from './archive-store.js';
import type {ProgressReporter} from './progress.js';
import {documentUrl, documentTarget} from './navigation.js';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.querySelector<T>(id)!;
let store: FileStore, initialStore: FileStore, workspace: RentalWorkspace, resources: Resources;
let workspaceStore: ArchiveFileStore;
let auth: DriveAuth | undefined, client: DriveClient | undefined;
let apiKey = '', switching = false, epoch = 0, resourceGeneration = 0, lastRevision = '';
let canLeave = () => true;
let authorizationRequired = false;
export function setNavigationGuard(guard: () => boolean) {canLeave = guard;}
const changed = () => window.dispatchEvent(new Event('rentals-storage'));
const report: ProgressReporter = detail => window.dispatchEvent(new CustomEvent('rentals-progress', {detail}));
const finishProgress = () => window.dispatchEvent(new CustomEvent('rentals-progress', {detail: null}));
const observed = new Set<HTMLImageElement>();
function loadImage(image: HTMLImageElement) {
        imageObserver.unobserve(image); observed.delete(image);
        const currentEpoch = epoch, generation = resourceGeneration, token = image.dataset.loadedResource;
        const path = image.dataset.mediaPath ?? decodeURIComponent(image.dataset.resource!.replace(/^\//, ''));
        const within = image.dataset.mediaRoot ?? (/^(listings|locations|buildings|sources)\/[^/]+\//.exec(path)?.[0].slice(0, -1));
        void resources.url(path, within).then(url => {
            if (epoch === currentEpoch && resourceGeneration === generation && image.dataset.loadedResource === token && image.isConnected) {
                image.src = url;
                if (image.dataset.failedAlt !== undefined) {
                    image.alt = image.dataset.failedAlt; delete image.dataset.failedAlt;
                    image.removeAttribute('title');
                }
            }
        }, error => {
            if (epoch !== currentEpoch || resourceGeneration !== generation || image.dataset.loadedResource !== token) return;
            image.dataset.failedAlt ??= image.alt;
            image.alt = error instanceof StorageError && error.status === 401 ? 'Для загрузки фото войдите в Google' : 'Фото недоступно';
            image.title = error.message; delete image.dataset.loadedResource;
        });
}
const imageObserver = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) loadImage(entry.target as HTMLImageElement);
}, {rootMargin: '300px'});

async function activate(next: FileStore, folder?: {id: string; resourceKey?: string}) {
    if (!canLeave()) return;
    $('#error').hidden = true;
    const archive = new ArchiveFileStore(next, report);
    const candidate = new RentalWorkspace(archive, report, archive.individualFiles);
    const url = new URL(location.href);
    const sameFolder = folder && url.searchParams.get('drive') === folder.id;
    const file = sameFolder ? url.searchParams.get('file') ?? 'index.md' : 'index.md';
    await candidate.refresh(file);
    resources?.dispose(); store = next; workspace = candidate; resources = new Resources(archive);
    workspaceStore = archive;
    epoch++; resourceGeneration++; lastRevision = '';
    url.searchParams.set('file', file);
    if (folder) {
        url.searchParams.set('drive', folder.id);
        if (folder.resourceKey) url.searchParams.set('resourcekey', folder.resourceKey);
        else url.searchParams.delete('resourcekey');
        try {localStorage.setItem('smdn-rentals-folder', folder.id);} catch {}
    } else {url.searchParams.delete('drive'); url.searchParams.delete('resourcekey');}
    history.replaceState(null, '', url); buttons(); changed();
}
function showError(error: unknown) {$('#error').hidden = false; $('#error').textContent = (error as Error).message;}
function requireAuthorization(rejectedToken?: string) {
    // A delayed 401 from an earlier request must not revoke a newly issued token.
    if (rejectedToken && auth?.connected && auth.accessToken() !== rejectedToken) return;
    auth?.disconnect(); buttons();
    if (authorizationRequired) return;
    authorizationRequired = true;
    $('#auth-error').textContent = '';
    $<HTMLDialogElement>('#auth-dialog').showModal();
}
function authorizationRestored() {
    authorizationRequired = false;
    $<HTMLDialogElement>('#auth-dialog').close();
    resources.dispose(); resources = new Resources(workspaceStore);
    resourceGeneration++;
    hydrate(document);
    if ($<HTMLDialogElement>('#gallery').open) hydrate($('#gallery'), true);
    window.dispatchEvent(new Event('rentals-auth-restored'));
}
function buttons() {
    $<HTMLButtonElement>('#open-drive').disabled = switching || !auth;
    $('#open-drive').title = auth ? '' : 'Подключение Google Drive не настроено';
    $('#open-drive').textContent = store instanceof DriveFileStore ? auth?.connected && !store.anonymous ? 'Выбрать папку' : 'Войти снова' : 'Google Drive';
    $<HTMLButtonElement>('#open-public-drive').disabled = switching || !apiKey;
    $('#leave-drive').hidden = !(store instanceof DriveFileStore) && !new URL(location.href).searchParams.has('drive');
}
async function connect() {
    if (!auth || !client || switching) return;
    $('#error').hidden = true;
    switching = true; buttons();
    report({phase: 'connect'});
    try {
        const reconnecting = store instanceof DriveFileStore && !store.anonymous && !auth.connected;
        if (!auth.connected) {await auth.initialize(); await auth.signIn();}
        const query = new URL(location.href).searchParams, id = query.get('drive');
        if (reconnecting) {authorizationRestored(); return;}
        if (id && (!(store instanceof DriveFileStore) || store.anonymous)) {
            const key = query.get('resourcekey'); if (key) client.setResourceKey(id, key);
            await activate(await DriveFileStore.open(client, id), {id, resourceKey: key ?? undefined});
        } else {
            let remembered: string | undefined;
            try {remembered = localStorage.getItem('smdn-rentals-folder') ?? undefined;} catch {}
            const folder = await chooseDriveFolder(client, id ?? remembered);
            if (folder) await activate(await DriveFileStore.open(client, folder.id), folder);
        }
        if (authorizationRequired) authorizationRestored();
    } catch (error) {
        if ($<HTMLDialogElement>('#auth-dialog').open) $('#auth-error').textContent = (error as Error).message;
        else showError(error);
    } finally {switching = false; buttons(); finishProgress();}
}
const ready = (async () => {
    store = initialStore = await openFileStore(new URL('./storage.json', location.href));
    workspaceStore = new ArchiveFileStore(store, report);
    workspace = new RentalWorkspace(workspaceStore, report, workspaceStore.individualFiles); resources = new Resources(workspaceStore);
    try {
        const response = await fetch(new URL('./google.json', location.href));
        if (!response.ok) throw new Error('Не удалось прочитать настройки Google');
        const config = await response.json(); apiKey = config.apiKey ?? '';
        if (config.clientId) {
            auth = new DriveAuth(config.clientId);
            client = new DriveClient(() => auth!.accessToken(), fetch, requireAuthorization);
            void auth.initialize().catch(showError);
        }
        const query = new URL(location.href).searchParams, id = query.get('drive'), key = query.get('resourcekey');
        if (id) {
            const access = auth?.connected ? client : apiKey ? new DriveClient({apiKey}) : undefined;
            if (access) {if (key) access.setResourceKey(id, key); await activate(await DriveFileStore.open(access, id), {id, resourceKey: key ?? undefined});}
            else if (auth) requireAuthorization();
        }
    } catch (error) {
        showError(error);
        if (new URL(location.href).searchParams.has('drive') && auth && !auth.connected && error instanceof StorageError && [401, 403, 404].includes(error.status)) requireAuthorization();
    }
    buttons();
})();
export async function loadDocument(file: string) {
    await ready;
    if (new URL(location.href).searchParams.has('drive') && !(store instanceof DriveFileStore)) throw new Error('Войдите в Google, чтобы открыть папку по ссылке');
    const data = await workspace.refresh(file);
    if (lastRevision && lastRevision !== data.revision) {resources.dispose(); resources = new Resources(workspaceStore); resourceGeneration++;}
    lastRevision = data.revision; $('#storage-name').textContent = data.name;
    return {...data, readOnly: !!workspaceStore.readOnly};
}
export function previewDocument(file: string, source: string) {
    const rental = isRentalFile(file) ? parseRental(source, file, {render: false}) : undefined;
    const document = parseDocument(source, file, rental);
    document.cards = document.cards.map(card=>({...card,properties:cardProperties(rental??{source:card.text,file})}));
    return document;
}
export async function saveDocument(file: string, source: string, version: string) {await ready; return workspace.save(file, source, version);}
export async function readWorkspaceFile(path: string) {await ready; return workspaceStore.read(validatePath(path));}
export function openDocument(file: string, hash = '') {
    validatePath(file);
    if (canLeave()) window.dispatchEvent(new CustomEvent('rentals-navigate', {detail: {file, hash}}));
}
export function hydrate(container: ParentNode, eager = false) {
    const currentEpoch = epoch;
    for (const image of observed) if (!image.isConnected) {imageObserver.unobserve(image); observed.delete(image);}
    for (const image of container.querySelectorAll<HTMLImageElement>('img[data-resource], img[data-media-path]')) {
        let path: string;
        try {path = image.dataset.mediaPath ?? decodeURIComponent(image.dataset.resource!.replace(/^\//, '')); validatePath(path);} catch {continue;}
        const token = `${currentEpoch}:${resourceGeneration}:${path}`;
        if (image.dataset.loadedResource !== token) {image.dataset.loadedResource = token; if (eager) loadImage(image); else {imageObserver.observe(image); observed.add(image);}}
    }
    for (const button of container.querySelectorAll<HTMLButtonElement>('button[data-play-media]')) {
        button.onclick = async () => {
            const player = button.parentElement?.querySelector<HTMLMediaElement>('audio,video');
            if (!player || button.disabled) return;
            const currentGeneration = resourceGeneration, original = button.textContent;
            button.disabled = true; button.textContent = 'Загрузка…';
            try {
                const url = await resources.url(validatePath(button.dataset.playMedia!), button.dataset.mediaRoot, player.tagName === 'AUDIO' ? 'audio' : 'video');
                if (epoch !== currentEpoch || currentGeneration !== resourceGeneration || !button.isConnected) return;
                player.src = url; player.hidden = false; button.hidden = true;
                await player.play().catch(() => {});
            } catch (reason) {
                if (button.isConnected) {button.textContent = 'Повторить загрузку'; button.title = (reason as Error).message;}
            } finally {
                button.disabled = false;
                if (button.textContent === 'Загрузка…') button.textContent = original;
            }
        };
    }
    for (const link of container.querySelectorAll<HTMLAnchorElement>('a[href^="/"]')) {
        const target = new URL(link.href); let path: string;
        try {path = validatePath(decodeURIComponent(target.pathname.slice(1)));} catch {continue;}
        if (path.endsWith('.md')) {
            if ((new URL(location.href).searchParams.get('file') ?? '').endsWith('/history.md')) path = path.replace(/^(listings)\/([^/]+)\.md$/, '$1/$2/index.md').replace(/^locations\/([^/]+)\.md$/, 'buildings/$1/index.md');
            // A real app URL also works with middle-click and the context menu,
            // which do not run the regular client-side navigation handler.
            link.href = documentUrl(path, location.href, target.hash);
            link.target = documentTarget(path, link.target);
            if (link.target === '_blank') link.rel = 'noopener noreferrer';
            link.onclick = event => {
                if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
                if (link.target && link.target !== '_self') {
                    if (link.target === '_blank') {
                        event.preventDefault();
                        // Inherit this tab's short-lived Drive session before severing the opener.
                        const tab = window.open(link.href, '_blank'); if (tab) tab.opener = null;
                    }
                    return;
                }
                event.preventDefault(); openDocument(path, target.hash);
            };
        } else if (path.startsWith('listings/') || path.startsWith('locations/') || path.startsWith('buildings/') || path.startsWith('sources/') || path.startsWith('communications/') || path.startsWith('index/')) {
            link.onclick = event => {
                event.preventDefault(); const tab = window.open('about:blank', '_blank'); if (tab) tab.opener = null;
                void resources.url(path).then(url => {if (tab && epoch === currentEpoch) tab.location.href = url; else tab?.close();}, error => {tab?.close(); showError(error);});
            };
        }
    }
}
$('#open-drive').addEventListener('click', () => {void connect();});
$('#auth-sign-in').addEventListener('click', async () => {
    $<HTMLButtonElement>('#auth-sign-in').disabled = true;
    try { await connect(); }
    finally { $<HTMLButtonElement>('#auth-sign-in').disabled = false; }
});
$('#auth-later').addEventListener('click', () => { $<HTMLDialogElement>('#auth-dialog').close(); });
$('#open-public-drive').addEventListener('click', async () => {
    const input = prompt('Ссылка на общедоступную папку Google Drive или её ID');
    if (!input || switching) return;
    $('#error').hidden = true;
    switching = true; buttons();
    report({phase: 'connect'});
    try {const folder = driveFolderLocation(input); const access = new DriveClient({apiKey}); if (folder.resourceKey) access.setResourceKey(folder.id, folder.resourceKey); await activate(await DriveFileStore.open(access, folder.id), folder);}
    catch (error) {showError(error);} finally {switching = false; buttons(); finishProgress();}
});
$('#leave-drive').addEventListener('click', async () => {try {await activate(initialStore); if (store === initialStore) auth?.disconnect(); buttons();} catch (error) {showError(error);}});
window.addEventListener('pagehide', event => {if (!event.persisted) resources?.dispose();});
