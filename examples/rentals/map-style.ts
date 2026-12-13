/** Presentation primitives only: all geographic meaning and colors come from files. */
export function mapColor(value: unknown): string | undefined {
    return typeof value === 'string' && /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,30})$/i.test(value) ? value : undefined;
}
/** Choose black or white text for hexadecimal fills, compositing alpha on white. */
export function mapColorText(value: unknown): string {
    const match = typeof value === 'string' && /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value);
    if (!match) return '#ffffff';
    const hex = match[1]!.length <= 4 ? [...match[1]!].map(c => c + c).join('') : match[1]!;
    const alpha = hex.length === 8 ? parseInt(hex.slice(6), 16) / 255 : 1;
    const channels = [0, 2, 4].map(i => {
        const channel = parseInt(hex.slice(i, i + 2), 16) / 255 * alpha + 1 - alpha;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    });
    const luminance = channels[0]! * 0.2126 + channels[1]! * 0.7152 + channels[2]! * 0.0722;
    return luminance > 0.179 ? '#000000' : '#ffffff';
}
const number = (value: unknown, min: number, max: number) => value !== '' && value !== undefined && Number.isFinite(Number(value)) && Number(value) >= min && Number(value) <= max ? Number(value) : undefined;
export function featureStyle(properties: Record<string, unknown> | null = {}) {
    properties ??= {};
    const candidates = {color: mapColor(properties.stroke), fillColor: mapColor(properties.fill),
        weight: number(properties['stroke-width'], 0, 100), opacity: number(properties['stroke-opacity'], 0, 1),
        fillOpacity: number(properties['fill-opacity'], 0, 1),
        dashArray: typeof properties['stroke-dasharray'] === 'string' && /^[\d., ]+$/.test(properties['stroke-dasharray']) ? properties['stroke-dasharray'] : undefined};
    return Object.fromEntries(Object.entries(candidates).filter(([, value]) => value !== undefined));
}
export function markerStyle(unit: {map_color?: string; map_dash?: string; map_fill_opacity?: string}) {
    return featureStyle({stroke: unit.map_color, fill: unit.map_color, 'stroke-dasharray': unit.map_dash, 'fill-opacity': unit.map_fill_opacity});
}

interface MarkerAppearance {
    format?: string;
    status?: {value: string} | null;
    map_color?: string;
    source_label?: string;
    location_certainty?: string;
    location_precision?: string;
}
export const markerUndecided = (unit: MarkerAppearance) => unit.format === 'markdown' && (!unit.status || unit.status.value === 'none');
export const markerUncertainty = (unit: MarkerAppearance) => unit.location_certainty === 'fake' ? '×' : unit.location_certainty && (unit.location_certainty !== 'confirmed' || ['area', 'street'].includes(unit.location_precision ?? '')) ? '?' : '';
const attribute = (text: string) => text.replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]!));

/** Each unit occupies one equal sector, even when several units share a status. */
export function markerIcon(units: readonly MarkerAppearance[]): string {
    if (!units.length) return '';
    const grouped = units.length > 1;
    const coordinate = (angle: number) => [16 + 13 * Math.sin(angle), 16 - 13 * Math.cos(angle)].map(n => Number(n.toFixed(5))).join(' ');
    const uncertainty = units.some(u => markerUncertainty(u) === '×') ? '×' : units.some(u => markerUncertainty(u)) ? '?' : '';
    const body = units.map((unit, index) => {
        const empty = markerUndecided(unit), color = mapColor(unit.map_color) ?? '#64748b';
        const style = `fill="${empty ? 'white' : color}" stroke="${empty ? color : 'white'}" stroke-width="${grouped ? 1 : 2}"`;
        if (!grouped) return `<circle cx="16" cy="16" r="13" ${style}${uncertainty ? ' stroke-dasharray="3 2"' : ''}/>`;
        const start = index * 2 * Math.PI / units.length, end = (index + 1) * 2 * Math.PI / units.length;
        return `<path data-marker-sector="${index}" d="M 16 16 L ${coordinate(start)} A 13 13 0 0 1 ${coordinate(end)} Z" ${style}/>`;
    }).join('');
    const unit = units[0]!, empty = markerUndecided(unit);
    const source = (unit.source_label ?? '').match(/[A-ZА-Я]/g)?.slice(0, 2).join('') || (unit.source_label || '?').slice(0, 1);
    const label = grouped ? `Квартир в этой точке: ${units.length}` : unit.source_label || 'Источник';
    // Keep the dashed outline outside the sectors: their solid strokes must
    // not fill its gaps, including when every undecided sector is white.
    const outline = grouped ? uncertainty
        ? '<circle cx="16" cy="16" r="14.5" fill="none" stroke="#475569" stroke-width="2" stroke-dasharray="3 2"/>'
        : `<circle cx="16" cy="16" r="13" fill="none" stroke="${units.some(markerUndecided) ? '#64748b' : 'white'}" stroke-width="1"/>` : '';
    const badge = grouped ? '<circle cx="16" cy="16" r="6.5" fill="white"/>' : '';
    return `<svg width="32" height="32" viewBox="0 0 32 32" aria-label="${attribute(label)}">${body}${outline}${badge}<text x="16" y="20" text-anchor="middle" fill="${grouped ? '#172f27' : empty ? mapColor(unit.map_color) ?? '#64748b' : mapColorText(mapColor(unit.map_color) ?? '#64748b')}" font-size="${grouped ? 10 : 11}" font-weight="bold">${grouped ? units.length : attribute(source)}</text>${uncertainty ? `<text x="27" y="10" text-anchor="middle" fill="black" stroke="white" paint-order="stroke" stroke-width="2" font-size="12">${uncertainty}</text>` : ''}</svg>`;
}
