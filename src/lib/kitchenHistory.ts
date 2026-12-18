import type { KitchenHistoryRow } from '../types';

export function parseKitchenCsv(csvText: string, synthetic = false): {
  rows: KitchenHistoryRow[];
  errors: string[];
} {
  const lines = csvText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    return { rows: [], errors: ['CSV needs a header row and at least one daily data row.'] };
  }
  const unquote = (value: string) => value.trim().replace(/^﻿/, '').replace(/^"(.*)"$/, '$1').trim();
  const headers = lines[0].split(',').map((h) => unquote(h).toLowerCase());
  const required = ['day', 'prepared', 'consumed', 'footfall', 'rain_mm', 'event_scale', 'holiday'];
  const missing = required.filter((col) => !headers.includes(col));
  if (missing.length > 0) {
    return { rows: [], errors: [`Missing CSV column(s): ${missing.join(', ')}`] };
  }

  const idx = Object.fromEntries(headers.map((h, i) => [h, i]));
  const rows: KitchenHistoryRow[] = [];
  const errors: string[] = [];

  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',').map(unquote);
    const day = parts[idx.day];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day ?? '') || !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day) {
      errors.push(`Row ${i + 1}: invalid date "${day}"`);
      continue;
    }
    const prepared = Math.round(Number(parts[idx.prepared]));
    const consumed = Math.round(Number(parts[idx.consumed]));
    const footfall = Math.round(Number(parts[idx.footfall]));
    const rain_mm = Number(parts[idx.rain_mm]);
    const event_scale = Number(parts[idx.event_scale]);
    const holidayRaw = (parts[idx.holiday] || '0').toLowerCase();
    const holiday = holidayRaw === '1' || holidayRaw === 'true' || holidayRaw === 'yes';

    if (
      required.some(col => !parts[idx[col]]) ||
      !['0', '1', 'true', 'false', 'yes', 'no'].includes(holidayRaw) ||
      !Number.isFinite(prepared) ||
      !Number.isFinite(consumed) ||
      !Number.isFinite(footfall) ||
      !Number.isFinite(rain_mm) ||
      !Number.isFinite(event_scale) ||
      prepared < 0 ||
      consumed < 0 ||
      consumed > prepared || footfall < 0 || rain_mm < 0 || event_scale < 0 || [prepared, consumed, footfall, rain_mm, event_scale].some(v => v > 1_000_000)
    ) {
      errors.push(`Row ${i + 1}: invalid counts (consumed must be <= prepared).`);
      continue;
    }

    rows.push({
      day,
      prepared,
      consumed,
      footfall,
      rain_mm,
      event_scale,
      holiday,
      synthetic,
    });
  }

  return {
    rows: rows.sort((a, b) => a.day.localeCompare(b.day)),
    errors,
  };
}

export function exportKitchenCsv(rows: KitchenHistoryRow[]): string {
  const header = 'day,prepared,consumed,footfall,rain_mm,event_scale,holiday';
  const sorted = [...rows].sort((a, b) => a.day.localeCompare(b.day));
  const body = sorted.map(
    (r) =>
      `${r.day},${r.prepared},${r.consumed},${r.footfall},${r.rain_mm},${r.event_scale},${r.holiday ? 1 : 0}`,
  );
  return [header, ...body].join('\n');
}

// First real import replaces only synthetic observations; subsequent imports merge by date.
export function mergeKitchenHistory(existing: KitchenHistoryRow[], imported: KitchenHistoryRow[], replace = false): KitchenHistoryRow[] {
  const real = imported.some(row => !row.synthetic);
  const history = replace ? [] : existing.filter(row => !real || !row.synthetic);
  const byDay = new Map(history.map(row => [row.day, row]));
  imported.forEach(row => byDay.set(row.day, row));
  return [...byDay.values()].sort((a,b) => a.day.localeCompare(b.day));
}

export const bengaluruToday = () => new Date(Date.now() + (330 * 60_000)).toISOString().slice(0,10);
