/** Presentation primitives only: all geographic meaning and colors come from files. */
export function mapColor(value: unknown): string | undefined {
    return typeof value === 'string' && /^(?:#[\da-f]{3,4}|#[\da-f]{6}|#[\da-f]{8}|[a-z]{1,30})$/i.test(value) ? value : undefined;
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
