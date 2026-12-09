import type {CatalogItem} from 'smdn/cat';

/** Extract an item's own Markdown, excluding child lists and their cards. */
export function itemContent(source: string, node: CatalogItem, includeChildren = false): string {
    const lines = source.split(/\r\n|\r|\n/);
    const start = node.position!.start.line - 1;
    const endLine = (position: NonNullable<CatalogItem['position']>) => position.end.line - (position.end.column === 1 ? 1 : 0);
    const end = endLine(node.position!);
    const first = lines[start] ?? '';
    const prefix = first.match(/^[ \t]*(?:[-+*]|[0-9]{1,9}[.)])[ \t]+/);
    if (!prefix) throw new Error(`Строка ${start + 1}: не удалось прочитать маркер пункта`);
    const indentation = [...prefix[0]].reduce((column, char) => char === '\t' ? column + 4 - column % 4 : column + 1, 0);
    const dedent = (line: string) => {
        let column = 0, index = 0;
        while (index < line.length && column < indentation && /[ \t]/.test(line[index]!)) {
            column = line[index++] === '\t' ? column + 4 - column % 4 : column + 1;
        }
        return ' '.repeat(Math.max(0, column - indentation)) + line.slice(index);
    };
    const children = node.item.children.filter(block => block.type === 'list' && block.position).map(block => ({
        start: block.position!.start.line - 1, end: endLine(block.position!),
    }));
    const own = [first.slice(prefix[0].length)];
    for (let line = start + 1; line < end; line++) {
        if (includeChildren || !children.some(child => child.start <= line && line < child.end)) own.push(dedent(lines[line] ?? ''));
    }
    return own.join('\n').trimEnd();
}
