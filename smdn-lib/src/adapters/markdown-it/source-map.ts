import type {Token} from 'markdown-it';
import type {Point, Position} from '../../markdown/index.js';

/** Optional source mapping. Never used to recognize links or build properties. */
export function sourceMap(source: string) {
    const lines = source.split(/\r\n|\r|\n/);
    const starts = [0];
    for (const match of source.matchAll(/\r\n|\r|\n/g)) starts.push(match.index! + match[0].length);
    const rowAt = (offset: number, rows: readonly number[]) => {
        let low = 0, high = rows.length;
        while (low + 1 < high) {
            const mid = (low + high) >>> 1;
            if (rows[mid]! <= offset) low = mid;
            else high = mid;
        }
        return low;
    };
    const point = (offset: number): Point => {
        const row = rowAt(offset, starts);
        return {offset, line: row + 1, column: offset - starts[row]! + 1};
    };
    const range = (start: number, end: number): Position => ({start: point(start), end: point(end)});
    return {
        block: (map: [number, number]) => range(starts[map[0]] ?? source.length, starts[map[1]] ?? source.length),
        inline(block: Token) {
            // markdown-it strips list/quote prefixes and normalizes newlines.
            // Compute each line's correspondence once, rather than per link.
            const localStarts: number[] = [];
            const originalStarts: number[] = [];
            let cursor = 0;
            for (const [row, content] of block.content.split('\n').entries()) {
                localStarts.push(cursor);
                const sourceRow = (block.map?.[0] ?? 0) + row;
                const line = lines[sourceRow] ?? '';
                const indent = content.match(/^[ \t]*/)![0].length;
                const column = line.replace(/\0/g, '\uFFFD').lastIndexOf(content.slice(indent));
                originalStarts.push((starts[sourceRow] ?? source.length) + Math.max(0, column) - indent);
                cursor += content.length + 1;
            }
            const offset = (index: number) => {
                const row = rowAt(index, localStarts);
                return originalStarts[row]! + index - localStarts[row]!;
            };
            return (start: number, end: number) => range(offset(start), offset(end));
        },
    };
}
