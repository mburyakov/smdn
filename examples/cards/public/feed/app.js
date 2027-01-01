import {CardFeed, photoTypes} from '../../feed.ts';
import {documentQuery} from '../../address.ts';
import {setupCamera} from './camera.js';
import {openFileStore} from '../../storage.ts';
import {Resources} from '../../resources.ts';
import {DriveAuth} from '../../drive-auth.ts';
import {DriveClient, DriveFileStore} from '../../drive.ts';

const $ = selector => document.querySelector(selector);
const input = $('#text'), picker = $('#files'), status = $('#status'), retry = $('#retry');
const attachments = $('#attachments');
picker.accept = photoTypes;
const lastDocument = 'cards-feed:' + new URL('./', location.href).pathname;
const query = new URLSearchParams(location.search);
if (query.has('launch')) {
    // The installed app has one fixed start_url. Remember only the document address.
    try {
        const saved = new URLSearchParams(localStorage.getItem(lastDocument));
        for (const [key, value] of saved) query.set(key, value);
    } catch {}
    query.delete('launch');
    history.replaceState(null, '', './?' + query);
}
const path = query.get('file') ?? 'cards.md';
const drive = query.get('drive');
const address = documentQuery(path, drive, query.get('resourcekey'));
$('#open-classic').onclick = () => location.assign('../index.html?' + address);
let model, auth, resources, busy = false, error = '';

async function openStore() {
    if (!drive) return openFileStore(new URL('../storage.json', location.href));
    if (!auth) {
        const config = await fetch('../google.json', {cache: 'no-store'}).then(response => response.json());
        const session = new DriveAuth(config.clientId);
        await session.initialize();
        auth = session;
    }
    if (!auth.connected) return;
    const client = new DriveClient(() => auth.accessToken(), fetch, token => {
        if (token && auth.connected && auth.accessToken() !== token) return;
        auth.disconnect();
        updateForm();
    });
    if (query.has('resourcekey')) client.setResourceKey(drive, query.get('resourcekey'));
    return DriveFileStore.open(client, drive);
}

function updateForm() {
    const problem = model?.problem;
    const locked = busy || !model?.loaded || model.store.readOnly;
    const signIn = auth && !auth.connected;
    input.disabled = picker.disabled = $('#attach').disabled = locked;
    $('#menu-toggle').disabled = !!model?.sending;
    $('#send').disabled = locked || !!problem || !!signIn;
    for (const button of $('#photos').children) button.disabled = busy;
    retry.hidden = busy || (model?.loaded && !signIn);
    retry.textContent = signIn ? 'Войти в Google' : 'Повторить';
    status.textContent = busy ? (model?.sending ? 'Отправка…' : 'Загрузка…')
        : error || (signIn ? 'Для доступа к документу нужен вход' : problem || '');
    status.classList.toggle('error', !busy && !!(error || (input.value && problem)));
    input.setAttribute('aria-invalid', String(!!(input.value && problem)));
}

const images = new IntersectionObserver(entries => {
    for (const {target: image, isIntersecting} of entries) {
        if (!isIntersecting) continue;
        images.unobserve(image);
        const missing = () => image.parentElement.classList.add('is-missing');
        image.onerror = missing;
        resources.url(image.dataset.mediaPath, image.dataset.mediaRoot)
            .then(url => { image.src = url; }, missing);
    }
}, {root: $('main'), rootMargin: '400px'});

function render(refresh = false) {
    images.disconnect();
    if (refresh) {
        resources?.dispose();
        resources = new Resources(model.store);
    }
    const feed = $('#feed');
    feed.replaceChildren();
    if (!model.cards.length) {
        const empty = document.createElement('p');
        empty.className = 'empty';
        empty.textContent = 'Здесь пока нет карточек';
        feed.append(empty);
    }
    for (const card of model.cards) {
        const bubble = document.createElement('article');
        bubble.id = card.id;
        bubble.innerHTML = card.html;
        const title = document.createElement('h2');
        title.textContent = card.name;
        bubble.prepend(title);
        for (const link of bubble.querySelectorAll('[data-card-target]')) link.href = '#' + link.dataset.cardTarget;
        for (const p of bubble.querySelectorAll('p')) {
            if (Array.from(p.childNodes).every(node => node.matches?.('.card-media') || !node.textContent.trim())) {
                p.classList.add('gallery');
            }
        }
        feed.append(bubble);
        for (const image of bubble.querySelectorAll('img[data-media-path]')) images.observe(image);
    }
    $('main').scrollTop = $('main').scrollHeight;
}

function resize() {
    input.style.height = 'auto';
    input.style.height = input.scrollHeight + 'px';
}

function previews() {
    for (const img of $('#photos').querySelectorAll('img')) URL.revokeObjectURL(img.src);
    $('#photos').replaceChildren();
    model.photos.forEach(({file}, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.setAttribute('aria-label', 'Убрать фото ' + file.name);
        const img = new Image();
        img.alt = file.name;
        img.src = URL.createObjectURL(file);
        button.append(img);
        button.onclick = () => {
            model.photos.splice(index, 1);
            error = '';
            previews();
            updateForm();
        };
        $('#photos').append(button);
    });
}

async function load(signIn = false) {
    busy = true;
    error = '';
    updateForm();
    try {
        if (signIn) await auth.signIn();
        if (!model) {
            const store = await openStore();
            if (!store) return;
            model = new CardFeed(store, path);
        }
        await model.load();
        document.title = path.split('/').at(-1) + ' · Лента карточек';
        try { localStorage.setItem(lastDocument, address); } catch {}
        render(true);
    } catch (failure) { error = failure.message; }
    finally { busy = false; updateForm(); }
}

retry.onclick = () => load(auth && !auth.connected);
input.oninput = () => {
    model.text = input.value;
    error = '';
    resize();
    updateForm();
};
$('#attach').onclick = () => attachments.showModal();
$('#cancel').onclick = () => attachments.close();
attachments.onclick = event => {
    if (event.target === attachments) attachments.close();
};
function addPhotos(files) {
    model.attach(files);
    error = '';
    previews();
    $('#photos').scrollLeft = $('#photos').scrollWidth;
    $('main').scrollTop = $('main').scrollHeight;
    updateForm();
}
const openCamera = setupCamera(file => addPhotos([file]));
$('#camera').onclick = () => {
    attachments.close();
    openCamera();
};
$('#gallery').onclick = () => {
    attachments.close();
    picker.click();
};
picker.onchange = () => {
    if (!picker.files.length) return;
    try { addPhotos(Array.from(picker.files)); }
    catch (failure) { error = failure.message; updateForm(); }
    picker.value = '';
};
$('form').onsubmit = async event => {
    event.preventDefault();
    if (busy || !model || model.problem) return;
    const previous = model.cards;
    busy = true;
    error = '';
    try {
        const sending = model.send();
        updateForm();
        await sending;
        input.value = model.text;
        resize();
        previews();
    } catch (failure) { error = failure.message; }
    finally {
        busy = false;
        updateForm();
        if (previous !== model.cards) render(!!error);
    }
};
await load();
