import {DriveClient, driveFolderLocation, type DriveFile} from './drive.js';

/** A folder browser using the same OAuth token as file access; no Picker API key. */
export function chooseDriveFolder(client: DriveClient, initialId?: string): Promise<DriveFile | undefined> {
    const dialog = document.querySelector<HTMLDialogElement>('#drive-folders')!;
    const list = dialog.querySelector<HTMLElement>('#drive-folder-list')!;
    const status = dialog.querySelector<HTMLElement>('#drive-folder-status')!;
    const trail = dialog.querySelector<HTMLElement>('#drive-folder-trail')!;
    const choose = dialog.querySelector<HTMLButtonElement>('#drive-folder-choose')!;
    const input = dialog.querySelector<HTMLInputElement>('#drive-folder-url')!;
    let current: DriveFile | undefined;
    let selected: DriveFile | undefined;
    let sequence = 0;
    let crumbs: {id: string; name: string}[] = [];
    const button = (text: string, click: () => void) => {
        const element = document.createElement('button');
        element.type = 'button'; element.textContent = text; element.onclick = click;
        return element;
    };
    const show = async (id: string, shared = false, history?: typeof crumbs) => {
        const request = ++sequence;
        status.textContent = 'Загрузка папок…'; list.replaceChildren(); choose.disabled = true;
        try {
            const folder = !shared && id !== 'root' ? (await client.metadata(id)).file : undefined;
            const folders = (await client.folders(id, shared)).sort((a, b) => a.name.localeCompare(b.name));
            if (!dialog.open || request !== sequence) return;
            current = folder;
            crumbs = history ?? (folder ? [{id: 'root', name: 'Мой диск'}, {id: folder.id, name: folder.name}]
                : [{id: shared ? 'shared' : 'root', name: shared ? 'Доступные мне' : 'Мой диск'}]);
            trail.replaceChildren(...crumbs.map((crumb, index) => button(crumb.name, () => { void show(crumb.id, crumb.id === 'shared', crumbs.slice(0, index + 1)); })));
            for (const child of folders) list.append(button('▱ ' + child.name, () => { void show(child.id, false, [...crumbs, {id: child.id, name: child.name}]); }));
            choose.disabled = !current;
            status.textContent = folders.length ? `Папок: ${folders.length}` : 'Вложенных папок нет';
        } catch (error) {
            if (request === sequence && dialog.open) status.textContent = (error as Error).message;
        }
    };
    return new Promise(resolve => {
        dialog.addEventListener('close', () => { sequence++; resolve(selected); }, {once: true});
        dialog.querySelector<HTMLButtonElement>('#drive-folder-cancel')!.onclick = () => dialog.close();
        dialog.querySelector<HTMLButtonElement>('#drive-my-files')!.onclick = () => { void show('root'); };
        dialog.querySelector<HTMLButtonElement>('#drive-shared-files')!.onclick = () => { void show('root', true); };
        dialog.querySelector<HTMLFormElement>('#drive-folder-form')!.onsubmit = event => {
            event.preventDefault();
            try {
                const folder = driveFolderLocation(input.value);
                if (folder.resourceKey) client.setResourceKey(folder.id, folder.resourceKey);
                void show(folder.id);
            }
            catch (error) { status.textContent = (error as Error).message; }
        };
        choose.onclick = () => { selected = current; dialog.close(); };
        input.value = '';
        dialog.showModal();
        void show(initialId ?? 'root');
    });
}
