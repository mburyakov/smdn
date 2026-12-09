// Moving Doors has its own catalogue section and a rolling availability window.
export const isMovingDoors = d => d?.source_key === 'movingdoors' || String(d?.id || '').startsWith('website-movingdoors-');

export function availabilityWindow(now = new Date()) {
  const today = new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Nicosia',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
  const [year, month, day] = today.split('-').map(Number);
  const target = new Date(Date.UTC(year, month - 1 + 2, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return {today, through:target.toISOString().slice(0,10)};
}

export function movingDoorsEligible(d, now = new Date()) {
  if (!isMovingDoors(d)) return true;
  const date = d.availability?.available_from_date;
  return /^\d{4}-\d{2}-\d{2}$/.test(date || '') && date <= availabilityWindow(now).through;
}
