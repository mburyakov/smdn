export interface LocationEntry {
    id: string;
    apartmentId?: string;
    metadata: {
        complex?: string;
        source_key?: string;
        url?: string;
        address?: string;
        verified_coordinates?: {latitude: number; longitude: number; precision?: string};
        geolocation_review?: {final_location?: string; coordinate_reliability?: string; profile?: string};
    };
}
export function selectLocations(entries: Iterable<LocationEntry>): {
    locations: {name: string; aliases: Set<string>; entries: LocationEntry[]}[];
    byListing: Map<string, string>;
};
export function hasApartmentPoint(metadata: LocationEntry['metadata']): boolean;
export function locationCoordinates(place: {name: string; aliases: Set<string>; entries: LocationEntry[]}, references?: Record<string, unknown>): {latitude: number; longitude: number} | undefined;
