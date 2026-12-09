export interface Zones {
    features: {properties: {id: string}; geometry: {coordinates: [number, number][][]}}[];
    version?: number;
    expanded_from_version?: number;
    boundary_margin_m?: number;
    uncertain_boundaries?: {coordinates: [number, number][]; margin_m: number}[];
}
export interface ZoneClassification {
    section: string;
    possible_zones: string[];
    reason: string;
    coordinates?: {latitude: number; longitude: number};
}
export const ZONE_LABELS: Record<string, string>;
export function pointInPolygon(point: [number, number], ring: [number, number][]): boolean;
export function boundaryDistance(point: [number, number], line: [number, number][]): number;
export function classifyLocation(data: Record<string, unknown>, zones: Zones, locations?: Record<string, {latitude: number; longitude: number}>): ZoneClassification;
export function catalogueSection(data: Record<string, unknown>, zones: Zones, locations?: Record<string, {latitude: number; longitude: number}>): {section: string; location: ZoneClassification};
