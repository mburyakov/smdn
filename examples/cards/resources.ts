import type {FileStore} from './storage.js';

/** Turns private storage bytes into browser URLs; reusable by a Drive adapter. */
export class Resources {
    private urls = new Map<string, Promise<string>>();
    private disposed = false;

    constructor(private store: FileStore) {}

    url(path: string, within?: string, kind: 'image' | 'audio' | 'video' = 'image'): Promise<string> {
        const key = JSON.stringify([path, within, kind]);
        let pending = this.urls.get(key);
        if (!pending) {
            pending = this.store.read(path, {within}).then(resource => {
                if ((within || kind !== 'image') && !resource.blob.type.startsWith(kind + '/')) {
                    throw new Error({image: 'Ожидался файл изображения', audio: 'Ожидался аудиофайл', video: 'Ожидался видеофайл'}[kind]);
                }
                if (this.disposed) throw new Error('Хранилище закрыто');
                return URL.createObjectURL(resource.blob);
            }).catch(error => { this.urls.delete(key); throw error; });
            this.urls.set(key, pending);
        }
        return pending;
    }

    dispose() {
        this.disposed = true;
        for (const pending of this.urls.values()) void pending.then(url => URL.revokeObjectURL(url), () => {});
        this.urls.clear();
    }
}
