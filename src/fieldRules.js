// Coordinates are supplied by the operator or captured once, never in the background.
export function coordinate(lat, lon) {
  if (lat == null || lon == null || !String(lat).trim() || !String(lon).trim()) return null;
  const point = [Number(lat), Number(lon)];
  return point.every(Number.isFinite) && Math.abs(point[0]) <= 90 && Math.abs(point[1]) <= 180 ? point : null;
}

export function distanceKm(a, b) {
  const rad = n => n * Math.PI / 180;
  const h = Math.sin(rad(b[0] - a[0]) / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(rad(b[1] - a[1]) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(Math.min(1, h)));
}

export function routeStops(stops, origin) {
  const located = stops.filter(s => s.point);
  const result = [];
  let point = origin || located[0]?.point;
  while (located.length) {
    const index = located.reduce((best, s, i) =>
      distanceKm(point, s.point) < distanceKm(point, located[best].point) ? i : best, 0);
    const [next] = located.splice(index, 1);
    result.push(next);
    point = next.point;
  }
  return result.concat(stops.filter(s => !s.point));
}

export const mapSearch = query => {
  const q = String(query || '').trim().slice(0, 160);
  return q ? 'https://www.google.com/maps/search/?' + new URLSearchParams({ api:'1', query:q }) : '';
};

export const cleanPhone = v => String(v || '').replace(/[٠-٩]/g, n => String(n.charCodeAt(0) - 1632))
  .replace(/[۰-۹]/g, n => String(n.charCodeAt(0) - 1776))
  .replace(/\D/g, '').replace(/^(?:0020|20)(?=1\d{9}$)/, '0');
export const toCents = v => Math.round(Number(v || 0) * 100);
export function checkFieldCredit(customer, remaining) {
  if (toCents(remaining) <= 0) return;
  if (!customer || !Number.isFinite(Number(customer.creditLimit)) || toCents(customer.creditLimit) <= 0) {
    throw new Error('البيع الآجل من عهدة المندوب يحتاج عميلًا له حد ائتماني مسجل.');
  }
  if (Math.max(0, toCents(customer.balance)) + toCents(remaining) > toCents(customer.creditLimit)) {
    throw new Error('البيع موقوف: الفاتورة تتجاوز الحد الائتماني للعميل.');
  }
}
