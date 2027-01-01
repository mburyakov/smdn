import {createServer, type IncomingMessage, type ServerResponse} from 'node:http';
import {createHash, randomUUID} from 'node:crypto';
import {readFile, writeFile, rename, rm, stat, realpath, chmod, readdir, mkdir, lstat} from 'node:fs/promises';
import {basename, dirname, extname, resolve, sep} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {pathUrl} from './address.js';
import {validatePath} from './paths.js';

class HttpError extends Error {
    constructor(public status: number, message: string) { super(message); }
}

const mime: Record<string, string> = {
    '.webmanifest': 'application/manifest+json',
    '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.map': 'application/json', '.json': 'application/json; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
    '.avif': 'image/avif', '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
    '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4',
    '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime',
};
const version = (content: Uint8Array) => '"' + createHash('sha256').update(content).digest('hex') + '"';
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char]!));

async function body(request: IncomingMessage, limit = 2 * 1024 * 1024): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of request.iterator({destroyOnReturn: false})) {
        const bytes = Buffer.from(chunk as Uint8Array);
        size += bytes.length;
        if (size > limit) {
            request.resume();
            throw new HttpError(413, `Файл превышает ${limit / 1024 / 1024} МБ`);
        }
        chunks.push(bytes);
    }
    return Buffer.concat(chunks);
}

/** A static application and a generic HTTP filesystem. No Markdown processing. */
export async function startServer(input: string, port = 4173, options: {assets?: string; imageSources?: readonly string[]; archiveUploadLimit?: number} = {}) {
    const requested = resolve(input);
    let root = dirname(requested);
    let initialFile: string | undefined = basename(requested);
    try { if ((await stat(requested)).isDirectory()) { root = requested; initialFile = undefined; } }
    catch { /* A missing file can be created through the filesystem endpoint. */ }
    const realRoot = await realpath(root);
    const assetRoot = options.assets ?? fileURLToPath(new URL('./dist/', import.meta.url));
    const inside = (path: string, directory = realRoot) => path === directory || path.startsWith(directory + sep);
    const safePath = async (path: string, missing = false): Promise<string> => {
        try { validatePath(path, true); }
        catch (error) { throw new HttpError(400, (error as Error).message); }
        const candidate = resolve(root, path);
        let parent = candidate;
        while (true) {
            try {
                if (!inside(await realpath(parent))) throw new HttpError(403, 'Путь находится за пределами проекта');
                return candidate;
            } catch (error) {
                if (!missing || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
                const next = dirname(parent);
                if (next === parent) throw error;
                parent = next;
            }
        }
    };
    let operation = Promise.resolve();
    const serialize = <T>(task: () => Promise<T>): Promise<T> => {
        const result = operation.then(task);
        operation = result.then(() => {}, () => {});
        return result;
    };
    const sendFile = (response: ServerResponse, content: Buffer, path: string, head = false) => {
        response.writeHead(200, {'Content-Type': mime[extname(path).toLowerCase()] ?? 'application/octet-stream', 'Content-Length': content.byteLength, ETag: version(content)});
        response.end(head ? undefined : content);
    };
    const server = createServer(async (request, response) => {
        response.setHeader('X-Content-Type-Options', 'nosniff');
        response.setHeader('Cache-Control', 'no-store');
        // GIS injects its stylesheet; inline JavaScript remains disallowed.
        response.setHeader('Content-Security-Policy', `default-src 'self'; script-src 'self' https://accounts.google.com; style-src 'self' 'unsafe-inline' https://accounts.google.com; img-src 'self' blob: data: ${(options.imageSources ?? []).join(' ')}; media-src 'self' blob:; connect-src 'self' https://www.googleapis.com https://accounts.google.com https://oauth2.googleapis.com; frame-src https://accounts.google.com; object-src 'none'; base-uri 'none'; frame-ancestors 'none'`);
        response.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
        try {
            const url = new URL(request.url ?? '/', 'http://localhost');
            const filesystem = url.pathname.startsWith('/files/');
            if ((request.method === 'PUT' || request.method === 'MKCOL') && filesystem) {
                const local = new URL(`http://${request.headers.host}`);
                const origin = request.headers.origin;
                if (!['localhost', '127.0.0.1'].includes(local.hostname) || (origin && origin !== local.origin)) throw new HttpError(403, 'Запрос должен исходить с этой страницы');
                const path = decodeURIComponent(url.pathname.slice('/files/'.length));
                if (!path) throw new HttpError(400, 'Не указан путь файла');
                if (request.method === 'MKCOL') {
                    await serialize(async () => {
                        const candidate = await safePath(path, true);
                        try { await mkdir(candidate); }
                        catch (error) {
                            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
                            if (!(await lstat(candidate)).isDirectory()) throw new HttpError(409, 'Имя папки уже занято файлом или ссылкой');
                        }
                    });
                    response.writeHead(204).end();
                    return;
                }
                const photo = /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i.test(path);
                const content = await body(request, path === 'workspace.zip' ? options.archiveUploadLimit : photo ? 25 * 1024 * 1024 : undefined);
                await serialize(async () => {
                    const candidate = await safePath(path, true);
                    let current: Buffer | undefined;
                    try { current = await readFile(candidate); }
                    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
                    const match = request.headers['if-match'];
                    const create = request.headers['if-none-match'];
                    if (!match && !create) throw new HttpError(428, 'Отсутствует версия файла');
                    if ((match && create) || (create && create !== '*')) throw new HttpError(400, 'Некорректное условие записи');
                    if ((create && current !== undefined) || (match && (current === undefined || match !== version(current)))) throw new HttpError(412, 'Файл изменён извне');
                    let target = candidate;
                    try { target = await realpath(candidate); }
                    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
                    let mode: number | undefined;
                    try { mode = (await stat(target)).mode & 0o777; }
                    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
                    const temporary = resolve(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
                    try {
                        await writeFile(temporary, content, {flag: 'wx', mode});
                        if (mode !== undefined) await chmod(temporary, mode);
                        await rename(temporary, target);
                    } finally { await rm(temporary, {force: true}); }
                    sendFile(response, content, path);
                });
                return;
            }
            if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Метод не поддерживается');
            const head = request.method === 'HEAD';
            if (!filesystem) {
                if (url.pathname === '/files') { response.writeHead(308, {Location: '/files/'}).end(); return; }
                if (url.pathname === '/' && initialFile && !url.searchParams.has('file')) {
                    response.writeHead(302, {Location: '/index.html?' + new URLSearchParams({file: initialFile})}).end();
                    return;
                }
                if (url.pathname === '/feed') { response.writeHead(308, {Location: '/feed/' + url.search}).end(); return; }
                if (url.pathname === '/feed/' && initialFile && !url.searchParams.has('file') && !url.searchParams.has('drive')) {
                    response.writeHead(302, {Location: '/feed/?' + new URLSearchParams({file: initialFile})}).end();
                    return;
                }
                const asset = url.pathname.endsWith('/') ? url.pathname.slice(1) + 'index.html' : url.pathname.slice(1);
                if (!['index.html', 'app.js', 'app.js.map', 'style.css', 'storage.json', 'google.json',
                    'feed/index.html', 'feed/app.js', 'feed/app.js.map', 'feed/style.css', 'feed/manifest.webmanifest',
                    'feed/icon-192.png', 'feed/icon-512.png'].includes(asset)) throw new HttpError(404, 'Файл не найден');
                sendFile(response, await readFile(resolve(assetRoot, asset === 'storage.json' ? 'local-storage.json' : asset)), asset, head);
                return;
            }
            const decoded = decodeURIComponent(url.pathname.slice('/files/'.length));
            const path = decoded.endsWith('/') ? decoded.slice(0, -1) : decoded;
            const target = await safePath(path);
            const info = await stat(target);
            if (url.searchParams.has('within')) {
                const directory = await realpath(await safePath(url.searchParams.get('within')!));
                const actual = await realpath(target);
                if (!actual.startsWith(directory + sep)) throw new HttpError(403, 'Файл находится за пределами разрешённой папки');
            }
            if (info.isDirectory()) {
                if (!url.pathname.endsWith('/')) { response.writeHead(308, {Location: '/files' + pathUrl(path + '/')}).end(); return; }
                const entries: {name: string; path: string; kind: 'file' | 'directory'}[] = [];
                for (const entry of await readdir(target, {withFileTypes: true})) {
                    const entryPath = path ? path + '/' + entry.name : entry.name;
                    try {
                        const item = await stat(await safePath(entryPath));
                        if (item.isDirectory() || item.isFile()) entries.push({name: entry.name, path: entryPath, kind: item.isDirectory() ? 'directory' : 'file'});
                    } catch { /* Do not list entries outside the workspace or unavailable files. */ }
                }
                entries.sort((a, b) => a.path.localeCompare(b.path));
                const listing = {name: basename(root), id: `${info.dev}:${info.ino}`, entries};
                if (request.headers.accept?.includes('application/json')) {
                    response.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
                    response.end(head ? undefined : JSON.stringify(listing));
                } else {
                    const links = entries.map(entry => `<li><a href="/files${pathUrl(entry.path + (entry.kind === 'directory' ? '/' : ''))}">${escapeHtml(entry.name + (entry.kind === 'directory' ? '/' : ''))}</a></li>`).join('\n');
                    const parent = path ? `<li><a href="/files${pathUrl(path.includes('/') ? path.slice(0, path.lastIndexOf('/')) + '/' : '')}">../</a></li>` : '';
                    response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
                    response.end(head ? undefined : `<!doctype html><html lang="ru"><head><meta charset="utf-8"><title>/${escapeHtml(path)}</title></head><body><a href="/index.html">Карточки</a><ul>${parent}${links}</ul></body></html>`);
                }
            } else if (info.isFile()) sendFile(response, await readFile(target), path, head);
            else throw new HttpError(404, 'Файл не найден');
        } catch (error) {
            const code = (error as NodeJS.ErrnoException).code;
            const status = error instanceof HttpError ? error.status : error instanceof URIError ? 400
                : ['ENOENT', 'ENOTDIR'].includes(code ?? '') ? 404 : ['EACCES', 'EPERM'].includes(code ?? '') ? 403 : 500;
            response.writeHead(status, {'Content-Type': 'text/plain; charset=utf-8'}).end((error as Error).message);
        }
    });
    await new Promise<void>((success, failure) => {
        server.once('error', failure);
        server.listen(port, '127.0.0.1', () => { server.off('error', failure); success(); });
    });
    return {
        url: `http://127.0.0.1:${(server.address() as {port: number}).port}`,
        path: root,
        async close() {
            await operation;
            server.closeAllConnections();
            await new Promise<void>((done, reject) => server.close(error => error ? reject(error) : done()));
        },
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    const input = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('./workspaces/notes/', import.meta.url));
    const app = await startServer(input, Number(process.env.PORT ?? 4173));
    console.log(`Карточки: ${app.url}\nФайлы: ${app.path}\nРазбор Markdown выполняется в браузере.`);
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void app.close().then(() => process.exit()); });
}
