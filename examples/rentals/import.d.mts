export function importArchive(options: {
    archiveRoot: string;
    workFile: string;
    output: string;
    copyArchive?: boolean;
}): Promise<{listings: number; locations: number; originalListings: number; updates: number; photos: number; output: string}>;
