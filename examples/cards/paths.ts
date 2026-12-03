/** Logical workspace paths use / on every storage backend. */
export const directoryOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));

export function normalizePath(path: string): string {
    const parts: string[] = [];
    for (const part of path.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') {
            if (!parts.length) throw new Error('Путь находится за пределами проекта');
            parts.pop();
        } else parts.push(part);
    }
    return parts.join('/');
}

export function resolvePath(file: string, relative: string): string {
    return normalizePath(relative.startsWith('/') ? relative : directoryOf(file) + '/' + relative);
}

export function validatePath(path: string, directory = false): string {
    if ((!path && !directory) || /[\\\p{Cc}]/u.test(path)
        || (path !== '' && path.split('/').some(part => !part || part === '.' || part === '..'))) {
        throw new Error('Ожидался путь внутри проекта');
    }
    return path;
}
