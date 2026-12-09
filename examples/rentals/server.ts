import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {startServer} from '../cards/server.js';

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('./workspaces/sample/', import.meta.url));
const server = await startServer(root, Number(process.env.PORT ?? 4175), {
    assets: fileURLToPath(new URL('./dist/', import.meta.url)),
    imageSources: ['https://*.tile.openstreetmap.org'],
    archiveUploadLimit: 256 * 1024 * 1024,
});
console.log(`Аренда: ${server.url}\nФайлы: ${server.path}`);
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void server.close().then(() => process.exit()); });
