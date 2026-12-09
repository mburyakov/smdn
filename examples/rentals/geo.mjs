export function isPoint(point) {
    return !!point && Number.isFinite(point.latitude) && Number.isFinite(point.longitude)
        && Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;
}

export function distanceMeters(a, b) {
    const radians = degrees => degrees * Math.PI / 180;
    const latitude = radians(b.latitude - a.latitude), longitude = radians(b.longitude - a.longitude);
    const h = Math.sin(latitude / 2) ** 2 + Math.cos(radians(a.latitude)) * Math.cos(radians(b.latitude)) * Math.sin(longitude / 2) ** 2;
    return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
}
