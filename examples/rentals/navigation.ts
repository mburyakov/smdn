import {validatePath} from '../cards/paths.js';
import {isMessagesFile} from './conversations.js';

/** Chat links open beside the apartment, including links in Markdown and property lists. */
export const documentTarget = (file: string, requested = '') => isMessagesFile(file) ? '_blank' : requested || '_self';

export interface MapViewState {latitude: number; longitude: number; zoom: number; card?: string}
export function readMapView(hash: string): MapViewState | undefined {
    const params = new URLSearchParams(hash.replace(/^#/, '')), parts = params.get('map')?.split(',');
    if (!parts || parts.length !== 3 || parts.some(p => !p.trim())) return;
    const [latitude, longitude, zoom] = parts.map(Number);
    if (![latitude, longitude, zoom].every(Number.isFinite) || Math.abs(latitude!) > 90 || Math.abs(longitude!) > 180 || !Number.isInteger(zoom) || zoom! < 0 || zoom! > 22) return;
    return {latitude: latitude!, longitude: longitude!, zoom: zoom!, ...(params.get('card') ? {card: params.get('card')!} : {})};
}
export function mapViewHash(state: MapViewState): string {
    const params = new URLSearchParams({map: [state.latitude.toFixed(6), state.longitude.toFixed(6), state.zoom].join(',')});
    if (state.card) params.set('card', state.card);
    return '#' + params.toString().replace(/%2C/g, ',');
}
export function documentView(file: string, hash = ''): 'map' | 'render' | 'markdown' {
    const requested = new URLSearchParams(hash.replace(/^#/, '')).get('view');
    if (requested === 'markdown') return 'markdown';
    if (isMessagesFile(file)) return 'render';
    if (readMapView(hash)) return 'map';
    if (requested === 'render') return 'render';
    return file.startsWith('collections/') ? 'map' : 'render';
}

/** Keep document links inside the mounted app and the selected Drive folder. */
export function documentUrl(file: string, current: string | URL, hash = ''): string {
    validatePath(file);
    const url = new URL(current);
    url.searchParams.set('file', file);
    url.hash = hash;
    return url.href;
}
