import type { KitchenHistoryRow, SavedSurplusForecast } from '../types';
import SAMPLE_KITCHEN_CSV from '../../examples/kitchen-history.csv?raw';
export { SAMPLE_KITCHEN_CSV };
import { parseKitchenCsv } from './kitchenHistory';
export { parseKitchenCsv, exportKitchenCsv } from './kitchenHistory';

export interface ForecastMetrics {
  mae: number;
  rmse: number;
  wapePercent: number | null;
  biasMeals: number;
  n: number;
}

export interface ForecastBacktestRow {
  day: string;
  prepared: number;
  actualConsumed: number;
  predictedConsumed: number;
  actualSurplus: number;
  predictedSurplus: number;
  low: number;
  high: number;
  covered: boolean;
}

export interface ForecastResult {
  available: boolean;
  reason?: string;
  records: number;
  model?: 'boosting-ensemble' | 'weekday-baseline';
  modelLabel?: string;
  predictedSurplus?: number;
  predictedConsumption?: number;
  low?: number;
  high?: number;
  holdoutMaeMeals?: number;
  baselineMaeMeals?: number;
  metrics?: ForecastMetrics;
  baselineMetrics?: ForecastMetrics;
  selection?: { boostingMae: number; baselineMae: number; records: number };
  split?: { training: number; selection: number; untouchedTest: number };
  testRows?: ForecastBacktestRow[];
  observedIntervalCoveragePercent?: number;
  featureImportance?: Array<{ feature: string; importance: number }>;
  synthetic?: boolean;
  quality?: string;
  warnings?: string[];
  dataFingerprint?: string;
  lastActualDay?: string;
}

export interface KitchenAnalysisReport {
  records: number;
  totalPrepared: number;
  totalConsumed: number;
  totalSurplus: number;
  surplusPercent: number | null;
  synthetic: boolean;
  daily: Array<{
    day: string;
    prepared: number;
    consumed: number;
    surplus: number;
    footfall: number;
    rain_mm: number;
  }>;
  weekday: Array<{ weekday: number; days: number; meanSurplus: number }>;
  feedback: {
    records: Array<{
      day: string;
      forecastId: string;
      predicted: number;
      actual: number;
    }>;
    metrics: ForecastMetrics | null;
  };
}

export function getSampleHistoryRows(): KitchenHistoryRow[] {
  return parseKitchenCsv(SAMPLE_KITCHEN_CSV, true).rows;
}

function weekdayIndex(dayIso: string): number {
  const d = new Date(`${dayIso}T00:00:00Z`).getUTCDay();
  return (d + 6) % 7;
}

function computeMetrics(actual: number[], predicted: number[]): ForecastMetrics {
  const n = actual.length;
  if (n === 0) return { mae: 0, rmse: 0, wapePercent: null, biasMeals: 0, n: 0 };
  let absSum = 0;
  let sqSum = 0;
  let diffSum = 0;
  let actSum = 0;
  for (let i = 0; i < n; i++) {
    const err = actual[i] - predicted[i];
    absSum += Math.abs(err);
    sqSum += err * err;
    diffSum += predicted[i] - actual[i];
    actSum += Math.abs(actual[i]);
  }
  return {
    mae: Number((absSum / n).toFixed(2)),
    rmse: Number(Math.sqrt(sqSum / n).toFixed(2)),
    wapePercent: actSum > 0 ? Number(((absSum / actSum) * 100).toFixed(2)) : null,
    biasMeals: Number((diffSum / n).toFixed(2)),
    n,
  };
}

export interface ForecastInput {
  day: string;
  planned: number;
  footfall: number;
  rain_mm: number;
  event_scale: number;
  holiday: boolean;
}

export async function runSurplusForecast(
  history: KitchenHistoryRow[],
  input: ForecastInput,
  signal?: AbortSignal,
): Promise<ForecastResult> {
  const prior = history.filter((h) => h.day < input.day)
    .sort((a, b) => a.day.localeCompare(b.day)).slice(-730);
  // A cancelled/previous forecast may still be releasing the single Python worker.
  // Retry only the explicit busy status, not errors or timed-out training.
  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await fetch('/api/kitchen-forecast', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ history: prior, input }),
      signal,
    });
    const result = await response.json();
    if (response.status === 503 && result.error === 'Forecast service busy. Please retry.' && attempt < 2) {
      await new Promise<void>((resolve, reject) => {
        if (signal?.aborted) { reject(signal.reason); return; }
        const abort = () => { clearTimeout(timer); reject(signal?.reason); };
        const timer = setTimeout(() => {signal?.removeEventListener('abort', abort); resolve();}, 1500 * (attempt + 1));
        signal?.addEventListener('abort', abort, {once:true});
      });
      continue;
    }
    if (!response.ok) throw new Error(result.error || 'Forecast service unavailable.');
    return result as ForecastResult;
  }
  throw new Error('Forecast service busy. Please retry.');
}

export function computeKitchenAnalysis(
  history: KitchenHistoryRow[],
  savedForecasts: SavedSurplusForecast[],
): KitchenAnalysisReport {
  const rows = [...history].sort((a, b) => a.day.localeCompare(b.day));
  const totalPrepared = rows.reduce((s, r) => s + r.prepared, 0);
  const totalConsumed = rows.reduce((s, r) => s + r.consumed, 0);
  const totalSurplus = totalPrepared - totalConsumed;
  const lookup = new Map(rows.map((r) => [r.day, r]));

  // Earliest saved forecast per day matching actual prepared volume (matches annpurna analysis.py rule)
  const evaluated = new Map<
    string,
    { day: string; forecastId: string; predicted: number; actual: number }
  >();
  const chronoForecasts = [...savedForecasts].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt),
  );
  for (const f of chronoForecasts) {
    const h = lookup.get(f.day);
    if (!h || evaluated.has(f.day) || f.planned !== h.prepared) continue;
    evaluated.set(f.day, {
      day: f.day,
      forecastId: f.id,
      predicted: f.predictedSurplus,
      actual: h.prepared - h.consumed,
    });
  }
  const feedbackRows = Array.from(evaluated.values());
  const feedbackMetrics = feedbackRows.length
    ? computeMetrics(
        feedbackRows.map((r) => r.actual),
        feedbackRows.map((r) => r.predicted),
      )
    : null;

  const weekday = Array.from({ length: 7 }, (_, wd) => {
    const matching = rows.filter((r) => weekdayIndex(r.day) === wd);
    const meanSurplus = matching.length
      ? Number(
          (
            matching.reduce((s, r) => s + (r.prepared - r.consumed), 0) / matching.length
          ).toFixed(1),
        )
      : 0;
    return { weekday: wd, days: matching.length, meanSurplus };
  }).filter((w) => w.days > 0);

  return {
    records: rows.length,
    totalPrepared,
    totalConsumed,
    totalSurplus,
    surplusPercent: totalPrepared ? Number(((totalSurplus / totalPrepared) * 100).toFixed(1)) : null,
    synthetic: rows.some((r) => r.synthetic),
    daily: rows.slice(-90).map((r) => ({
      day: r.day,
      prepared: r.prepared,
      consumed: r.consumed,
      surplus: r.prepared - r.consumed,
      footfall: r.footfall,
      rain_mm: r.rain_mm,
    })),
    weekday,
    feedback: {
      records: feedbackRows,
      metrics: feedbackMetrics,
    },
  };
}
