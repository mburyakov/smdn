import {boundaryDistance, pointInPolygon} from './migration/interest_zones.mjs';

export interface Point {
    latitude: number;
    longitude: number
}

export interface Zones {
    boundary_margin_m?: number;
    uncertain_boundaries?: { coordinates: [number, number][]; margin_m: number; zone_ids?: string[] }[];
    features: {
        properties: { id: string; name?: string; [key: string]: unknown };
        geometry: { type: string; coordinates: any }
    }[]
}

export function zonesFor(point: Point | null, zones?: Zones, trusted = false) {
    const confirmed: string[] = [], possible: string[] = [];
    if (!point || !zones) return {confirmed, possible};
    const p: [number, number] = [point.longitude, point.latitude];
    const uncertain = zones.uncertain_boundaries?.some(b => boundaryDistance(p, b.coordinates.map(([lat, lon]) => [lon, lat])) <= b.margin_m);
    for (const f of zones.features) {
        const polygons: [number, number][][][] = f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : [];
        for (const rings of polygons) {
            const outer = rings[0];
            if (!outer) continue;
            const inside = pointInPolygon(p, outer) && !rings.slice(1).some(ring => pointInPolygon(p, ring));
            const nearby = rings.some(ring => boundaryDistance(p, ring) <= (zones.boundary_margin_m ?? 35));
            if (inside || nearby) possible.push(f.properties.id);
            if (inside && !nearby && !uncertain && trusted) confirmed.push(f.properties.id);
        }
    }
    return {confirmed: [...new Set(confirmed)], possible: [...new Set(possible)]};
}
