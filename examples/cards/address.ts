/** Escape each segment separately so directories remain visible in the URL. */
export function pathUrl(path: string): string {
    return '/' + path.split('/').map(encodeURIComponent).join('/');
}

/** Both interfaces address the saved document with the same storage parameters. */
export function documentQuery(file: string, drive?: string | null, resourceKey?: string | null): string {
    const query = new URLSearchParams({file});
    if (drive) query.set('drive', drive);
    if (drive && resourceKey) query.set('resourcekey', resourceKey);
    return query.toString();
}

/** A document is a URL path; the fragment is the card's literal name. */
export function cardUrl(file: string, name: string): string {
    return `${pathUrl(file)}#${encodeURI(name).replaceAll('#', '%23')}`;
}
