/** Escape each segment separately so directories remain visible in the URL. */
export function pathUrl(path: string): string {
    return '/' + path.split('/').map(encodeURIComponent).join('/');
}

/** A document is a URL path; the fragment is the card's literal name. */
export function cardUrl(file: string, name: string): string {
    return `${pathUrl(file)}#${encodeURI(name).replaceAll('#', '%23')}`;
}
