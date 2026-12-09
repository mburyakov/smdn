export interface Point {latitude: number; longitude: number}
export function isPoint(value: unknown): value is Point;
export function distanceMeters(a: Point, b: Point): number;
