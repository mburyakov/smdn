import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {parseCardDocument, readDocument, resolveUseCards} from './cards.js';
import {startServer} from './server.js';
import {HttpFileStore} from './storage.js';
import type {FileStore} from './storage.js';
import {Workspace} from './workspace.js';
import {Resources} from './resources.js';

const sources = (html: string) => [...html.matchAll(/<img[^>]* data-media-path="([^"]*)" data-media-root="([^"]*)"/g)].map(match => ({path: match[1]!.replaceAll('&amp;', '&'), root: match[2]!.replaceAll('&amp;', '&')}));

test('private resources share in-flight reads, retry failed reads and release Blob URLs when disposed', async () => {
    let reads = 0;
    const store: FileStore = {
        async list() { throw new Error('not used'); },
        async write() { throw new Error('not used'); },
        async read() {
            reads++;
            if (reads === 1) throw new Error('offline');
            return {blob: new Blob(['image bytes'], {type: 'image/png'}), version: 'opaque-version'};
        },
    };
    const resources = new Resources(store);
    await assert.rejects(resources.url('Card/photo.png', 'Card'), /offline/);
    const [first, second] = await Promise.all([resources.url('Card/photo.png', 'Card'), resources.url('Card/photo.png', 'Card')]);
    assert.equal(first, second);
    assert.equal(reads, 2);
    assert.equal(await (await fetch(first)).text(), 'image bytes');
    resources.dispose();
    await Promise.resolve();
    await assert.rejects(fetch(first));
});

test('scoped media players accept their own MIME family without treating audio as an image', async () => {
    const store: FileStore = {
        async list() { throw new Error('not used'); },
        async write() { throw new Error('not used'); },
        async read(path, options) {
            assert.equal(options?.within, 'chat');
            return {blob: new Blob(['media bytes'], {type: path.endsWith('.ogg') ? 'audio/ogg' : path.endsWith('.mp4') ? 'video/mp4' : 'text/plain'}), version: 'v1'};
        },
    };
    const resources = new Resources(store);
    try {
        await assert.rejects(resources.url('chat/note.ogg', 'chat'), /изображения/);
        const audio = await resources.url('chat/note.ogg', 'chat', 'audio');
        assert.equal((await fetch(audio)).headers.get('content-type'), 'audio/ogg');
        const video = await resources.url('chat/clip.mp4', 'chat', 'video');
        assert.equal((await fetch(video)).headers.get('content-type'), 'video/mp4');
        await assert.rejects(resources.url('chat/note.ogg', 'chat', 'video'), /видеофайл/);
        await assert.rejects(resources.url('chat/file.txt', 'chat', 'audio'), /аудиофайл/);
    } finally {resources.dispose();}
});

test('photos belong to the nearest card; document thumbnails and inspector previews retain Markdown order and alt text', () => {
    const result = readDocument(`![Вне карточки](outside.jpg)

- [Родитель](smdn: "name") ![**Лицо**](front.jpg "Спереди")

  - [Потомок](smdn: "name") ![Деталь](detail.jpg)

  Сзади ![Спинка](back.jpg).

- [Сосед](smdn: "name") ![Фото](photo.jpg)
`, 'каталог/clothes.md');
    const images = sources(result.html);
    assert.deepEqual(images.map(image => [image.path, image.root]), [
        ['каталог/Родитель/front.jpg', 'каталог/Родитель'],
        ['каталог/Потомок/detail.jpg', 'каталог/Потомок'],
        ['каталог/Родитель/back.jpg', 'каталог/Родитель'],
        ['каталог/Сосед/photo.jpg', 'каталог/Сосед'],
    ]);
    assert.equal(result.html.match(/class="card-media media-inline/g)?.length, 5);
    assert.match(result.html, /Фото должно находиться внутри карточки/);
    assert.match(result.html, /alt="Лицо" title="Спереди"/);
    assert.deepEqual(sources(result.cards[0]!.html).map(image => image.path), ['каталог/Родитель/front.jpg', 'каталог/Родитель/back.jpg']);
    assert.equal(result.cards[0]!.html.match(/class="card-media media-large/g)?.length, 2);
    assert.doesNotMatch(result.cards[0]!.html, /detail\.jpg/);
    assert.equal(sources(readDocument('- [A](smdn: "name") ![](a.jpg)').cards[0]!.html).length, 1);
});

test('absolute, external and escaping photo paths produce accessible placeholders without image requests', () => {
    for (const path of ['/photo.jpg', '//example.org/photo.jpg', 'https://example.org/photo.jpg', 'data:image/png;base64,AAAA',
        'C:/photo.jpg', '../secret.jpg', 'nested/../../secret.jpg', '%2e%2e/secret.jpg', '%2Fsecret.jpg', 'nested%2F..%2Fsecret.jpg',
        'nested%5Csecret.jpg', '%00.jpg', '%FF.jpg']) {
        const result = readDocument(`- [A](smdn: "name") ![Подпись](${path})`);
        for (const html of [result.html, result.cards[0]!.html]) {
            assert.equal(sources(html).length, 0, path);
            assert.match(html, /is-missing/);
            assert.match(html, /role="img" aria-label="/);
        }
    }
    for (const name of ['.', '..', 'A/B']) {
        assert.match(readDocument(`- [${name}](smdn: "name") ![Фото](photo.jpg)`).cards[0]!.html, /допустимым именем папки/);
    }
});

test('reference-style images and use inspectors keep the original file and card media context', () => {
    const file = 'clothes/original.md';
    const target = parseCardDocument('- [Вещь](smdn: "name") ![Фото][photo]\n\n[photo]: <детали/снимок 100%25 %23 %252F.jpg>', file).render();
    const useFile = 'clothes/move.md';
    const occurrence = parseCardDocument('- [Вещь](smdn-ref: "use")', useFile).render(new Map([[file, ['Вещь']]]));
    const resolved = resolveUseCards(occurrence, useFile, new Map([[file, target]]));
    const image = sources(resolved.cards[0]!.inspector!.html)[0]!;
    assert.equal(image.root, 'clothes/Вещь');
    assert.equal(image.path, 'clothes/Вещь/детали/снимок 100% # %2F.jpg');
    assert.equal(sources(resolved.html).length, 0);
    const withLinks = readDocument('- [A](smdn: "name") ![[B](smdn-ref:)](a.jpg) [C](smdn-ref:)\n- [B](smdn: "name")\n- [C](smdn: "name")');
    assert.match(withLinks.cards[0]!.html, /href="\/cards\.md#C"/);
});

test('media HTTP serves the card folder beside nested Markdown, preserves bytes and isolates traversal and symlinks', {timeout: 8000}, async () => {
    const root = await mkdtemp(join(tmpdir(), 'smdn-media-'));
    const outside = await mkdtemp(join(tmpdir(), 'smdn-media-outside-'));
    const file = 'каталог/clothes.md';
    const name = 'Вещь # 100%';
    const folder = join(root, 'каталог', name);
    await mkdir(join(folder, 'детали'), {recursive: true});
    await mkdir(join(root, 'каталог', 'Чужая'));
    const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
    await writeFile(join(folder, 'детали', 'снимок # %2F.PNG'), photo);
    await writeFile(join(root, 'каталог', 'Чужая', 'other.png'), photo);
    await writeFile(join(outside, 'outside.png'), photo);
    await symlink(join(root, 'каталог', 'Чужая', 'other.png'), join(folder, 'link.png'));
    await symlink(outside, join(folder, 'external'));
    await writeFile(join(folder, 'text.txt'), 'not a photo');
    const source = `- [${name}](smdn: "name") ![Фото](детали/снимок%20%23%20%252F.PNG)`;
    await writeFile(join(root, file), source);
    const app = await startServer(root, 0);
    const store = new HttpFileStore(new URL('/files/', app.url));
    const workspace = new Workspace(store);
    const media = (path: string) => app.url + '/files/' + ['каталог', name, ...path.split('/')].map(encodeURIComponent).join('/') + '?' + new URLSearchParams({within: 'каталог/' + name});
    try {
        const snapshot = await workspace.refresh(file);
        assert.equal(snapshot.error, undefined);
        const image = sources(snapshot.documentHtml)[0]!;
        const response = await fetch(media('детали/снимок # %2F.PNG'));
        assert.equal(await (await store.read(image.path, {within: image.root})).blob.text(), photo.toString());
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('content-type'), 'image/png');
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), photo);
        const head = await fetch(media('детали/снимок # %2F.PNG'), {method: 'HEAD'});
        assert.equal(head.status, 200);
        assert.equal((await head.arrayBuffer()).byteLength, 0);
        assert.equal((await fetch(media('missing.png'))).status, 404);
        const resources = new Resources(store);
        await assert.rejects(resources.url('каталог/' + name + '/text.txt', 'каталог/' + name), /Ожидался файл изображения/);
        resources.dispose();
        assert.equal((await fetch(media('link.png'))).status, 403);
        assert.equal((await fetch(media('external/outside.png'))).status, 403);
        const draft = workspace.preview(file, source + ' ![Ещё](missing.png)');
        assert.equal(sources(draft.cards[0]!.html).length, 2);
        assert.equal(sources(draft.documentHtml).length, 2);
        assert.equal(await readFile(join(root, file), 'utf8'), source);
    } finally {
        await app.close();
        await rm(root, {recursive: true, force: true});
        await rm(outside, {recursive: true, force: true});
    }
});
