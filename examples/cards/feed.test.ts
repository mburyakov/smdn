import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test, {type TestContext} from 'node:test';
import {readCards} from './cards.js';
import {documentQuery} from './address.js';
import {CardFeed} from './feed.js';
import {startServer} from './server.js';
import {HttpFileStore, StorageError} from './storage.js';

const path = 'notes/list.md';
const original = '# Список\r\n\r\n- [Первая запись](smdn: "name")';
const photo = (data: string) => new File([data], 'image.jpg', {type: 'image/jpeg'});

async function fixture(t: TestContext) {
    const root = await mkdtemp(join(tmpdir(), 'cards-feed-'));
    const directory = join(root, 'notes');
    await mkdir(directory);
    const file = join(root, path);
    await writeFile(file, original);
    const app = await startServer(root, 0);
    t.after(async () => { await app.close(); await rm(root, {recursive: true, force: true}); });
    const store = new HttpFileStore(new URL('/files/', app.url));
    const feed = new CardFeed(store, path);
    await feed.load();
    return {feed, file, directory, store, url: app.url};
}

test('switching views preserves the document and Drive location, excluding unrelated parameters', () => {
    const file = 'Папка/записи #1 + 100% & ?.md';
    const drive = 'folder-id', resourcekey = 'folder-key';
    const query = documentQuery(file, drive, resourcekey);
    const classic = new URL('https://example.org/cards/index.html?launch#unrelated');
    const feed = new URL('./feed/?' + query, classic);
    const back = new URL('../index.html?' + query, feed);
    for (const url of [feed, back]) {
        assert.deepEqual(Object.fromEntries(url.searchParams), {file, drive, resourcekey});
        assert.equal(url.hash, '');
    }
    assert.equal(back.pathname, classic.pathname);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(documentQuery(file, null, resourcekey))), {file});
});

test('the feed is a separately installable page with assets scoped to /feed/', async t => {
    const {url} = await fixture(t);
    const page = await fetch(url + '/feed/?file=notes/list.md');
    const html = await page.text();
    assert.match(html, /popovertarget="feed-menu"/);
    assert.match(html, /<div id="feed-menu" popover>\s*<button [^>]*id="open-classic"/);
    assert.match(await (await fetch(url + '/index.html')).text(), /id="open-feed"/);
    assert.match(html, /rel="manifest"/);
    assert.match(html, /id="attach"[^>]*aria-controls="attachments"/);
    const sources = html.match(/<dialog id="attachments"[^>]*>([\s\S]*?)<\/dialog>/)?.[1] ?? '';
    assert.match(sources, /id="camera"/);
    assert.match(sources, /id="gallery"/);
    assert.match(sources, /id="cancel"/);
    assert.doesNotMatch(html.split('</form>')[0]!, /id="camera"|id="gallery"/);
    const gallery = html.match(/<input id="files"[^>]*>/)?.[0] ?? '';
    assert.match(gallery, /type="file" multiple/);
    assert.doesNotMatch(gallery, /capture/);
    assert.doesNotMatch(html, /capture="environment"/);
    const camera = html.match(/<dialog id="viewfinder"[^>]*>([\s\S]*?)<\/dialog>/)?.[1] ?? '';
    assert.match(camera, /<video [^>]*muted playsinline/);
    for (const id of ['shutter', 'flip-camera', 'camera-done', 'camera-retry']) assert.ok(camera.includes('id="' + id + '"'));
    assert.doesNotMatch(html, /markdown-editor|inspector/);
    const manifest = await fetch(url + '/feed/manifest.webmanifest');
    assert.equal(manifest.headers.get('content-type'), 'application/manifest+json');
    const {scope, display, start_url, icons} = await manifest.json();
    assert.equal(display, 'standalone');
    assert.equal(new URL(scope, manifest.url).pathname, '/feed/');
    for (const asset of [start_url, 'app.js', 'style.css', ...icons.map((icon: {src: string}) => icon.src)]) {
        assert.equal((await fetch(new URL(asset, manifest.url))).status, 200);
    }
});

test('invalid first lines are blocked before any writes, including duplicate normalized names', async t => {
    const {feed, file, directory} = await fixture(t);
    for (const text of [' \nОписание', ' Первая   запись \nОписание']) {
        feed.text = text;
        assert.ok(feed.problem);
        await assert.rejects(feed.send(), {message: feed.problem});
        assert.equal(feed.text, text);
    }
    assert.deepEqual(await readdir(directory), ['list.md']);
    assert.equal(await readFile(file, 'utf8'), original);
});

test('the draft requires a blank line before a description and writes one CAT paragraph break', async t => {
    const {feed, file, directory} = await fixture(t);
    feed.text = 'Название\nОписание';
    feed.attach([photo('image')]);
    assert.match(feed.problem, /пустую строку/);
    await assert.rejects(feed.send(), /пустую строку/);
    assert.equal(feed.text, 'Название\nОписание');
    assert.equal(feed.photos.length, 1);
    assert.deepEqual(await readdir(directory), ['list.md']);
    feed.text = 'Название\r\n  \r\nОписание\r\nПродолжение\r\n\r\nАбзац';
    assert.equal(feed.problem, '');
    await feed.send();
    const source = await readFile(file, 'utf8');
    assert.ok(source.includes('- [Название](smdn: "name")\r\n\r\n  Описание\r\n  Продолжение\r\n\r\n  Абзац'));
});

test('folder name restrictions apply only while photos are attached', async t => {
    const {feed, directory, file} = await fixture(t);
    feed.attach([photo('test')]);
    for (const name of ['..', 'a\\b', 'a/b']) {
        feed.text = name;
        await assert.rejects(feed.send(), /папки/);
    }
    feed.photos.pop();
    assert.equal(feed.problem, '');
    await feed.send();
    assert.equal(readCards(await readFile(file, 'utf8'), path).at(-1)?.name, 'a/b');
    assert.deepEqual(await readdir(directory), ['list.md']);
});

test('send appends one literal CAT item and two distinct scoped photos, then advances the version', async t => {
    const {feed, file, directory} = await fixture(t);
    const name = 'Шарф [1] & *2* #5';
    feed.text = '  ' + name + ' \n\nСиний\n- [Не карточка](smdn: "name")';
    feed.attach([photo('front'), photo('back')]);
    const names = ['image.jpg', 'image (2).jpg'];
    const sending = feed.send();
    await assert.rejects(feed.send(), /Идёт отправка/);
    await sending;
    const source = await readFile(file, 'utf8');
    assert.ok(source.startsWith(original + '\r\n\r\n- '));
    assert.doesNotMatch(source, /(?<!\r)\n/);
    const cards = readCards(source, path);
    assert.deepEqual(cards.map(c => c.name), ['Первая запись', name]);
    assert.match(cards[1]!.html, /Синий\n- \[Не карточка\]/);
    assert.ok(source.includes('![Фото](image.jpg)\r\n  ![Фото](<image (2).jpg>)'));
    for (const [index, filename] of names.entries()) {
        assert.ok(cards[1]!.html.includes('notes/Шарф [1] &amp; *2* #5/' + filename));
        assert.equal(await readFile(join(directory, name, filename), 'utf8'), ['front', 'back'][index]);
    }
    assert.equal(feed.text, '');
    assert.deepEqual(feed.photos, []);
    feed.text = 'Без фото';
    await feed.send();
    assert.ok(!(await readdir(directory)).includes('Без фото'));
    assert.equal(feed.cards.length, 3);
});

test('individual camera shots append to a gallery selection without replacing the draft', async t => {
    const {feed, directory} = await fixture(t);
    feed.text = 'Поездка\n\nМоре';
    feed.attach([photo('gallery A'), photo('gallery B')]);
    feed.attach([photo('shot A')]);
    feed.attach([photo('shot B')]);
    assert.equal(feed.text, 'Поездка\n\nМоре');
    await feed.send();
    const folder = join(directory, 'Поездка');
    assert.equal((await readdir(folder)).length, 4);
    assert.equal(await readFile(join(folder, 'image (3).jpg'), 'utf8'), 'shot A');
    assert.equal(await readFile(join(folder, 'image (4).jpg'), 'utf8'), 'shot B');
});

test('original names are kept on disk and escaped only in Markdown, without replacing existing files', async t => {
    const {feed, file, directory} = await fixture(t);
    const folder = join(directory, 'Тест');
    await mkdir(folder);
    await writeFile(join(folder, 'image.jpg'), 'existing');
    feed.text = 'Тест';
    const originalName = 'Фото (1) #2 %23 & 3?.JPEG';
    feed.attach([new File(['special'], originalName, {type: 'image/jpeg'}), photo('new')]);
    await feed.send();
    assert.equal(await readFile(join(folder, originalName), 'utf8'), 'special');
    assert.equal(await readFile(join(folder, 'image.jpg'), 'utf8'), 'existing');
    assert.equal(await readFile(join(folder, 'image (2).jpg'), 'utf8'), 'new');
    const saved = await readFile(file, 'utf8');
    assert.ok(saved.includes('![Фото](<Фото (1) %232 %2523 %26 3%3F.JPEG>)'));
    assert.ok(readCards(saved, path).at(-1)!.html.includes('data-media-path="notes/Тест/Фото (1) #2 %23 &amp; 3?.JPEG"'));
});

test('invalid attachment paths cannot escape the card directory', async t => {
    const {feed} = await fixture(t);
    for (const name of ['../other.jpg', 'dir/other.jpg', 'dir\\file.jpg', 'x\n.jpg']) {
        assert.throws(() => feed.attach([new File(['photo'], name, {type: 'image/jpeg'})]), /имя файла/);
    }
    assert.equal(feed.photos.length, 0);
});

test('a stale version reloads the feed and blocks a now-taken name without losing the draft', async t => {
    const {feed, file, directory} = await fixture(t);
    const external = original + '\r\n- [Сумка](smdn: "name")';
    await writeFile(file, external);
    const image = photo('bag');
    feed.attach([image]);
    feed.text = 'Сумка\n\nКожа';
    await assert.rejects(feed.send(), /Лента обновлена.*занято/);
    assert.equal(await readFile(file, 'utf8'), external);
    assert.equal(feed.cards.at(-1)?.name, 'Сумка');
    assert.match(feed.problem, /занято/);
    assert.equal(feed.text, 'Сумка\n\nКожа');
    assert.equal(feed.photos[0]!.file, image);
    await assert.rejects(feed.send(), /занято/);
    feed.text = 'Моя сумка\n\nКожа';
    await feed.send();
    assert.equal((await readdir(join(directory, 'Моя сумка'))).length, 1);
    assert.ok((await readFile(file, 'utf8')).startsWith(external));
});

test('retry after a partial upload, lost acknowledgement and document conflict reuses each uploaded file', async t => {
    const {feed, store, file, directory} = await fixture(t);
    const images = [photo('first'), photo('second')];
    feed.text = 'Пара\n\nОписание';
    feed.attach(images);
    const write = store.writeBlob.bind(store);
    let attempts = 0;
    store.writeBlob = async (path, content, version) => {
        const saved = await write(path, content, version);
        if (content.type === 'image/jpeg' && ++attempts === 2) throw new Error('Ответ потерян');
        return saved;
    };
    await assert.rejects(feed.send(), /Ответ потерян/);
    assert.equal(await readFile(file, 'utf8'), original);
    assert.equal(feed.text, 'Пара\n\nОписание');
    assert.deepEqual(feed.photos.map(p => p.file), images);
    const external = original + '\r\n- [Ещё одна](smdn: "name")';
    await writeFile(file, external);
    await assert.rejects(feed.send(), /Повторите отправку/);
    assert.equal(feed.problem, '');
    assert.equal(feed.photos.length, 2);
    assert.equal(feed.text, 'Пара\n\nОписание');
    assert.equal(feed.cards.at(-1)?.name, 'Ещё одна');
    store.writeBlob = (path, content, version) => {
        assert.equal(path, feed.path, 'only the Markdown write should be retried');
        return write(path, content, version);
    };
    await feed.send();
    assert.equal((await readdir(join(directory, 'Пара'))).length, 2);
    const saved = await readFile(file, 'utf8');
    assert.ok(saved.startsWith(external));
    assert.equal(saved.match(/!\[Фото\]/g)?.length, 2);
    assert.equal(feed.text, '');
    assert.deepEqual(feed.photos, []);
});

test('a failed conflict reload blocks further writes until the latest version is readable', async t => {
    const {feed, file} = await fixture(t);
    feed.text = 'Тест';
    feed.attach([photo('abc')]);
    await writeFile(file, original + '\n- [Первая запись](smdn: "name")');
    await assert.rejects(feed.send(), /повторное имя/);
    assert.equal(feed.loaded, false);
    await assert.rejects(feed.send(), /не загружен/);
    assert.equal(feed.text, 'Тест');
    assert.equal(feed.photos.length, 1);
    await writeFile(file, '- [Тест](smdn: "name")');
    await feed.load();
    assert.match(feed.problem, /занято/);
    assert.equal(feed.photos.length, 1);
});

test('a partial upload skips confirmed photos and picks a free name when a retry path was taken', async t => {
    const {feed, store, directory, file} = await fixture(t);
    feed.text = 'Тест';
    feed.attach([photo('abc'), photo('def')]);
    const write = store.writeBlob.bind(store);
    const paths: string[] = [];
    store.writeBlob = async (path, content, version) => {
        paths.push(path);
        if (paths.length === 2) throw new Error('Сбой загрузки');
        return write(path, content, version);
    };
    await assert.rejects(feed.send(), /Сбой загрузки/);
    const other = join(directory, 'Тест', 'image (2).jpg');
    await writeFile(other, 'xyz');
    await feed.send();
    assert.deepEqual(paths, ['notes/Тест/image.jpg', 'notes/Тест/image (2).jpg', 'notes/Тест/image (3).jpg', path]);
    assert.ok((await readFile(file, 'utf8')).includes('![Фото](<image (3).jpg>)'));
    assert.equal(await readFile(other, 'utf8'), 'xyz');
    assert.equal(await readFile(join(directory, 'Тест', 'image (3).jpg'), 'utf8'), 'def');
});

test('failed Markdown write keeps the draft until a successful retry', async t => {
    const {feed, directory, store, file} = await fixture(t);
    feed.text = 'Тест\n\nТекст';
    feed.attach([photo('abc')]);
    const filename = feed.photos[0]!.filename;
    const save = store.write.bind(store);
    store.write = async () => { throw new StorageError(503, 'Сбой записи'); };
    await assert.rejects(feed.send(), /Сбой записи/);
    assert.equal(feed.text, 'Тест\n\nТекст');
    assert.equal(feed.photos[0]!.filename, filename);
    assert.equal(await readFile(file, 'utf8'), original);
    store.write = save;
    await feed.send();
    assert.deepEqual(await readdir(join(directory, 'Тест')), [filename]);
    assert.equal(feed.cards.at(-1)?.name, 'Тест');
});
