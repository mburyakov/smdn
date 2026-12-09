import {validatePath} from '../cards/paths.js';

/** Keep document links inside the mounted app and the selected Drive folder. */
export function documentUrl(file: string, current: string | URL, hash = ''): string {
    validatePath(file);
    const url = new URL(current);
    url.searchParams.set('file', file);
    url.hash = hash;
    return url.href;
}
