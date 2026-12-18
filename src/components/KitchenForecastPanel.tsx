import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  CloudRain,
  Download,
  Filter,
  RefreshCw,
  Save,
  Trash2,
  Upload,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { TRANSLATIONS } from '../i18n/translations';
import {
  computeKitchenAnalysis,
  exportKitchenCsv,
  getSampleHistoryRows,
  parseKitchenCsv,
} from '../lib/kitchenForecast';
import { useKitchenForecast } from '../lib/useKitchenForecast';
import { bengaluruToday } from '../lib/kitchenHistory';
import { computeSmartFootfallEstimate } from '../lib/indianCalendar';
import type { Restaurant } from '../types';

export type ForecastSubSection = 'all' | 'forecast' | 'analytics' | 'history';

interface KitchenForecastPanelProps {
  restaurant: Restaurant | undefined;
  onPrefillStepA: (expectedServings: number) => void;
  activeSection?: ForecastSubSection;
}

const EMPTY_HISTORY: import('../types').KitchenHistoryRow[] = [];
const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

export const KitchenForecastPanel: React.FC<KitchenForecastPanelProps> = ({
  restaurant,
  onPrefillStepA,
  activeSection = 'all',
}) => {
  const {
    state,
    importKitchenHistory,
    loadSampleKitchenHistory,
    clearKitchenHistory,
    saveSurplusForecast,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const fileRef = useRef<HTMLInputElement | null>(null);
  const weatherRequestRef = useRef(0);

  const restId = restaurant?.id ?? 'R-01';
  const rawHistory = useMemo(
    () => state.kitchenHistory?.[restId] ?? EMPTY_HISTORY,
    [state.kitchenHistory, restId],
  );
  const usingSampleBaseline = state.kitchenHistory?.[restId] === undefined;
  const effectiveHistory = useMemo(
    () => (usingSampleBaseline ? getSampleHistoryRows() : rawHistory),
    [rawHistory, usingSampleBaseline],
  );
  const savedForRest = useMemo(
    () => (state.savedForecasts ?? []).filter((f) => f.restaurantId === restId),
    [state.savedForecasts, restId],
  );

  const todayIso = useMemo(bengaluruToday, []);

  const [targetDay, setTargetDay] = useState<string>(todayIso);
  const [rainMm, setRainMm] = useState<number>(0);
  const [eventScale, setEventScale] = useState<number>(1);
  const [holiday, setHoliday] = useState<boolean>(false);
  const [footfall, setFootfall] = useState<number>(195);
  const [planned, setPlanned] = useState<number>(220);
  const [autoSync, setAutoSync] = useState<boolean>(true);
  const [weatherLoading, setWeatherLoading] = useState<boolean>(false);
  const [weatherNote, setWeatherNote] = useState<string>('');
  const [csvError, setCsvError] = useState<string>('');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [historyWindowDays, setHistoryWindowDays] = useState<14 | 30 | 45 | 90>(45);

  const smartFootfall = useMemo(
    () => computeSmartFootfallEstimate(effectiveHistory.filter(row => row.day < targetDay), targetDay, rainMm, state.language),
    [effectiveHistory, targetDay, rainMm, state.language],
  );

  const applySmartContext = useCallback(
    (nextRainMm: number, dayIso: string) => {
      const smart = computeSmartFootfallEstimate(
        effectiveHistory.filter(row => row.day < dayIso),
        dayIso,
        nextRainMm,
        state.language,
      );
      setRainMm(nextRainMm);
      setEventScale(smart.calendar.eventScaleSuggested);
      setHoliday(smart.calendar.isHoliday);
      setFootfall(smart.estimatedFootfall);
      setPlanned(smart.plannedSuggested);
    },
    [effectiveHistory, state.language],
  );

  const fetchWeatherAndSync = useCallback(
    async (dayIso: string, shouldApplySmart: boolean) => {
      if (!restaurant) return;
      const requestId = ++weatherRequestRef.current;
      setWeatherLoading(true);
      try {
        const res = await fetch(
          `/api/weather?lat=${restaurant.location.lat}&lng=${restaurant.location.lng}&day=${encodeURIComponent(dayIso)}`,
        );
        const data = (await res.json()) as {
          rain_mm?: number;
          source?: string;
          error?: string;
        };
        if (requestId !== weatherRequestRef.current) return;
        if (res.ok && typeof data.rain_mm === 'number') {
          const mm = Number(data.rain_mm);
          setWeatherNote(`${mm} mm · ${data.source || 'Open-Meteo'}`);
          if (shouldApplySmart) {
            applySmartContext(mm, dayIso);
          } else {
            setRainMm(mm);
          }
        } else {
          setWeatherNote(data.error || 'Baseline weather');
          if (shouldApplySmart) {
            applySmartContext(rainMm, dayIso);
          }
        }
      } catch {
        if (requestId !== weatherRequestRef.current) return;
        setWeatherNote('Local weather baseline');
        if (shouldApplySmart) {
          applySmartContext(rainMm, dayIso);
        }
      } finally {
        if (requestId === weatherRequestRef.current) setWeatherLoading(false);
      }
    },
    [restaurant, applySmartContext, rainMm],
  );

  useEffect(() => {
    if (!autoSync) { weatherRequestRef.current++; setWeatherLoading(false); return; }
    applySmartContext(rainMm, targetDay);
    if (activeSection !== 'history') void fetchWeatherAndSync(targetDay, true);
    return () => { weatherRequestRef.current++; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restId, targetDay, autoSync, effectiveHistory, activeSection]);

  const forecast = useKitchenForecast(effectiveHistory, activeSection === 'history' ? null : {
    day: targetDay,
    planned: Math.max(1, Math.round(planned)),
    footfall: Math.max(0, Math.round(footfall)),
    rain_mm: Math.max(0, rainMm),
    event_scale: Math.max(0.5, eventScale),
    holiday,
  });

  const analysis = useMemo(
    () => computeKitchenAnalysis(effectiveHistory, savedForRest),
    [effectiveHistory, savedForRest],
  );

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvError('');
    const reader = new FileReader();
    reader.onerror = () => setCsvError('Could not read CSV file. Please try again.');
    if (file.size > 2_000_000) { setCsvError('CSV is too large (maximum 2 MB).'); e.target.value = ''; return; }
    reader.onload = () => {
      const text = String(reader.result || '');
      const parsed = parseKitchenCsv(text, false);
      if (parsed.rows.length === 0) {
        setCsvError(parsed.errors[0] || 'No valid CSV rows found.');
        return;
      }
      if (parsed.errors.length > 0) {
        setCsvError(parsed.errors.slice(0, 2).join(' '));
      }
      importKitchenHistory(restId, parsed.rows, false);
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const handleExportCsv = () => {
    if (effectiveHistory.length === 0) return;
    const csv = exportKitchenCsv(effectiveHistory);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${restId.toLowerCase()}-kitchen-history.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleSaveSnapshot = (e: React.FormEvent) => {
    e.preventDefault();
    if (forecast.available && typeof forecast.predictedSurplus === 'number') {
      saveSurplusForecast({
        restaurantId: restId,
        day: targetDay,
        planned,
        footfall,
        rain_mm: rainMm,
        event_scale: eventScale,
        holiday,
        predictedConsumption:
          forecast.predictedConsumption ?? Math.max(0, planned - forecast.predictedSurplus),
        predictedSurplus: forecast.predictedSurplus,
        lowSurplus: forecast.low ?? 0,
        highSurplus: forecast.high ?? forecast.predictedSurplus,
        method: forecast.model ?? 'boosting-ensemble',
        maeMeals: forecast.holdoutMaeMeals ?? 0,
        synthetic: forecast.synthetic,
      });
    }
  };

  const filteredDaily = useMemo(
    () => historyWindowDays === 90 ? analysis.daily : analysis.daily.slice(-historyWindowDays),
    [analysis.daily, historyWindowDays],
  );

  const filteredSummary = useMemo(() => {
    const totalPrepared = filteredDaily.reduce((s, d) => s + d.prepared, 0);
    const totalConsumed = filteredDaily.reduce((s, d) => s + d.consumed, 0);
    const totalSurplus = Math.max(0, totalPrepared - totalConsumed);
    const surplusPercent = totalPrepared
      ? Number(((totalSurplus / totalPrepared) * 100).toFixed(1))
      : 0;
    return { totalPrepared, totalConsumed, totalSurplus, surplusPercent };
  }, [filteredDaily]);

  const formatShortDate = useCallback((iso: string, includeWeekday = false) => {
    const d = new Date(`${iso}T12:00:00`);
    if (Number.isNaN(d.getTime())) return iso;
    return new Intl.DateTimeFormat('en-US', {
      ...(includeWeekday ? { weekday: 'short' } : {}),
      month: 'short',
      day: 'numeric',
    }).format(d);
  }, []);

  // Precision SaaS SVG chart with hatched surplus band, backtest marker, and interactive tooltip
  const trendChart = useMemo(() => {
    const pts = filteredDaily;
    if (pts.length === 0) return null;
    const rawMin = pts.reduce((min, p) => Math.min(min, p.consumed), 100);
    const rawMax = pts.reduce((max, p) => Math.max(max, p.prepared), 250);
    const minVal = Math.max(0, Math.floor((rawMin - 20) / 50) * 50);
    const maxVal = Math.ceil((rawMax + 25) / 50) * 50;
    const span = Math.max(50, maxVal - minVal);

    const w = 860;
    const h = 250;
    const padL = 42;
    const padR = 20;
    const padT = 22;
    const padB = 32;
    const innerW = w - padL - padR;
    const innerH = h - padT - padB;
    const xAt = (i: number) =>
      pts.length === 1 ? padL + innerW / 2 : padL + (i / (pts.length - 1)) * innerW;
    const yAt = (v: number) => padT + innerH - ((v - minVal) / span) * innerH;

    const preparedPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.prepared).toFixed(1)}`)
      .join(' ');
    const consumedPath = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.consumed).toFixed(1)}`)
      .join(' ');

    const areaBetweenPath =
      pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(p.prepared).toFixed(1)}`).join(' ') +
      ' ' +
      pts
        .slice()
        .reverse()
        .map((p, idx) => {
          const origIdx = pts.length - 1 - idx;
          return `L${xAt(origIdx).toFixed(1)},${yAt(p.consumed).toFixed(1)}`;
        })
        .join(' ') +
      ' Z';

    const yTicks: number[] = [];
    const tickStep = Math.max(50, Math.ceil(span / 600) * 100);
    for (let v = minVal; v <= maxVal; v += tickStep) {
      yTicks.push(v);
    }

    const tickCount = Math.min(6, pts.length);
    const xLabelIndices =
      tickCount <= 1
        ? [0]
        : Array.from({ length: tickCount }, (_, idx) =>
            Math.round((idx / (tickCount - 1)) * (pts.length - 1)),
          ).filter((val, idx, arr) => arr.indexOf(val) === idx);

    const firstBacktestDay = forecast?.testRows?.[0]?.day;
    const backtestStartIdx = firstBacktestDay
      ? pts.findIndex((p) => p.day >= firstBacktestDay)
      : -1;

    return {
      pts,
      w,
      h,
      padL,
      padR,
      padT,
      padB,
      innerW,
      innerH,
      xAt,
      yAt,
      preparedPath,
      consumedPath,
      areaBetweenPath,
      yTicks,
      xLabelIndices,
      backtestStartIdx,
    };
  }, [filteredDaily, forecast]);

  const maxWeekdayMean = Math.max(
    ...analysis.weekday.map((w) => w.meanSurplus),
    1,
  );
  const weekdayAxisMax = Math.max(80, Math.ceil(maxWeekdayMean / 20) * 20);
  const weekdayAxisTicks = [
    0,
    Math.round(weekdayAxisMax * 0.25),
    Math.round(weekdayAxisMax * 0.5),
    Math.round(weekdayAxisMax * 0.75),
    weekdayAxisMax,
  ];

  const activePoint =
    trendChart && hoverIdx !== null && trendChart.pts[hoverIdx]
      ? trendChart.pts[hoverIdx]
      : null;

  const showForecast = activeSection === 'all' || activeSection === 'forecast';
  const showAnalytics = activeSection === 'all' || activeSection === 'analytics';
  const showHistory = activeSection === 'all' || activeSection === 'history';

  return (
    <div className="space-y-4">
      {/* 1. FORECAST DESK: Warm Anna Seva planning ledger */}
      {showForecast && (
        <div className="editorial-card p-5 sm:p-6 space-y-5 w-full bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
            <div>
              <h3 className="font-display text-lg font-bold text-[#154334]">
                {t.extras.forecastTitle}
              </h3>
              <p className="text-xs text-[#6B7280] mt-0.5">
                Live weather, regional calendar, and {effectiveHistory.length}-day kitchen history for {restaurant?.name ?? 'Kitchen'}.
              </p>
            </div>

            <button
              type="button"
              onClick={() => {
                setAutoSync(true);
                void fetchWeatherAndSync(targetDay, true);
              }}
              disabled={weatherLoading}
              className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#C6E6DA] bg-[#EFF7F4] hover:bg-[#DCF1E9] text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#139A78] ${weatherLoading ? 'animate-spin' : ''}`} />
              <span>{t.extras.reSyncLive}</span>
            </button>
          </div>

          {/* Flat 3-Column Context Ledger */}
          <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#EAE6DD] border-b border-[#EAE6DD] pb-4">
            <div className="pb-3 md:pb-0 md:pr-5">
              <div className="text-[11px] font-medium text-[#6B7280]">Rainfall Forecast</div>
              <div className="font-mono text-xl font-bold text-[#154334] tabular-nums mt-0.5">
                {rainMm} mm{' '}
                <span className="text-xs font-normal text-[#139A78]">
                  ({smartFootfall.rainImpactPct >= 0 ? `+${smartFootfall.rainImpactPct}%` : `${smartFootfall.rainImpactPct}%`})
                </span>
              </div>
              <div className="text-[11px] text-[#6B7280] mt-0.5 truncate">
                {weatherNote || 'Open-Meteo · Asia/Kolkata'}
              </div>
            </div>

            <div className="py-3 md:py-0 md:px-5">
              <div className="text-[11px] font-medium text-[#6B7280]">Calendar & Season</div>
              <div className="text-sm font-bold text-[#2A2F38] truncate mt-1">
                {smartFootfall.calendar.festivalName || smartFootfall.calendar.weekdayName}
              </div>
              <div className="text-[11px] text-[#C86D0B] mt-0.5 truncate">
                {smartFootfall.calendar.seasonTag} · Scale {smartFootfall.calendar.eventScaleSuggested}x
              </div>
            </div>

            <div className="pt-3 md:pt-0 md:pl-5">
              <div className="text-[11px] font-medium text-[#6B7280]">Expected Footfall</div>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="font-mono text-xl font-bold text-[#139A78] tabular-nums">
                  {smartFootfall.estimatedFootfall}
                </span>
                <span className="text-xs text-[#6B7280]">
                  vs {smartFootfall.baselineWeekdayFootfall} avg ({smartFootfall.sameWeekdayCount}d)
                </span>
              </div>
              <div className="text-[11px] text-[#4C5D54] mt-0.5 truncate">
                Recommended prep: ~{smartFootfall.plannedSuggested} meals
              </div>
            </div>
          </div>

          {/* Scenario Form */}
          <form onSubmit={handleSaveSnapshot} className="space-y-4">
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 items-end">
              <div className="col-span-2 sm:col-span-2">
                <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                  {t.extras.targetDay}
                </label>
                <input
                  type="date"
                  value={targetDay}
                  onChange={(e) => {
                    setAutoSync(true);
                    setTargetDay(e.target.value);
                  }}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                  {t.extras.plannedMeals}
                </label>
                <input
                  type="number"
                  min={10}
                  max={2000}
                  value={planned}
                  onChange={(e) => {
                    setAutoSync(false);
                    setPlanned(Number(e.target.value) || 0);
                  }}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono tabular-nums text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                  {t.extras.expectedFootfall}
                </label>
                <input
                  type="number"
                  min={0}
                  max={2000}
                  value={footfall}
                  onChange={(e) => {
                    setAutoSync(false);
                    setFootfall(Number(e.target.value) || 0);
                  }}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono tabular-nums text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                  {t.extras.rainMm}
                </label>
                <div className="flex gap-1">
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    max={400}
                    value={rainMm}
                    onChange={(e) => {
                      setAutoSync(false);
                      setRainMm(Number(e.target.value) || 0);
                    }}
                    className="w-full min-h-[38px] px-2 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono tabular-nums text-[#2A2F38]"
                  />
                  <button
                    type="button"
                    onClick={() => void fetchWeatherAndSync(targetDay, autoSync)}
                    disabled={weatherLoading}
                    title={t.extras.fetchWeather}
                    className="min-h-[38px] px-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#EFF7F4] text-[#154334] cursor-pointer"
                  >
                    <CloudRain className="w-3.5 h-3.5 text-[#139A78]" />
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                  {t.extras.eventScale}
                </label>
                <input
                  type="number"
                  step="0.05"
                  min={0.5}
                  max={3}
                  value={eventScale}
                  onChange={(e) => {
                    setAutoSync(false);
                    setEventScale(Number(e.target.value) || 1);
                  }}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono tabular-nums text-[#2A2F38]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3 text-xs">
                <label className="inline-flex items-center gap-1.5 cursor-pointer text-[#2A2F38]">
                  <input
                    type="checkbox"
                    checked={holiday}
                    onChange={(e) => {
                      setAutoSync(false);
                      setHoliday(e.target.checked);
                    }}
                    className="rounded border-[#D8D1C2] accent-[#139A78]"
                  />
                  <span>{t.extras.holidayLabel}</span>
                </label>
                <span className="text-[11px] text-[#6B7280]">
                  {smartFootfall.calendar.advisorySummary}
                </span>
              </div>

              <button
                type="submit"
                className="min-h-[38px] px-4 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#EFF7F4] text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Save className="w-3.5 h-3.5 text-[#139A78]" />
                <span>{t.extras.saveSnapshotBtn}</span>
              </button>
            </div>
          </form>

          {/* Forecast Output Strip */}
          {forecast && !forecast.available && (
            <div className="border-t border-[#EAE6DD] pt-4 text-xs text-[#52525B]">
              {forecast.reason}
            </div>
          )}

          {forecast && forecast.available && (
            <div className="space-y-4 pt-4 border-t border-[#EAE6DD]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-[#6B7280]">
                  <span className="font-semibold text-[#154334]">{forecast.modelLabel}</span>
                  {' · '}
                  <span title={forecast.warnings?.join(" ")}>{forecast.records}-day rolling baseline{forecast.synthetic ? " · Synthetic demo data" : ""}</span>
                </div>

                {typeof forecast.predictedSurplus === 'number' && (
                  <button
                    type="button"
                    onClick={() => onPrefillStepA(forecast.predictedSurplus!)}
                    className="min-h-[38px] px-4 py-2 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <span>Send Surplus to Step A ({forecast.predictedSurplus})</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#EAE6DD] bg-[#FAF8F3] border border-[#EAE6DD] rounded-xl">
                <div className="p-3.5 bg-[#EFF7F4] rounded-t-xl sm:rounded-tr-none sm:rounded-l-xl">
                  <div className="text-[11px] text-[#4C5D54]">{t.extras.predictedSurplus}</div>
                  <div className="font-mono text-2xl font-bold text-[#139A78] tabular-nums mt-0.5">
                    {forecast.predictedSurplus}
                  </div>
                  <div className="text-[10px] text-[#4C5D54]">
                    Est. Consumed: {forecast.predictedConsumption}
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] text-[#6B7280]">{t.extras.expectedRange}</div>
                  <div className="font-mono text-xl font-bold text-[#154334] tabular-nums mt-0.5">
                    {forecast.low} – {forecast.high}
                  </div>
                  <div className="text-[10px] text-[#6B7280]">{t.common.servings}</div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] text-[#6B7280]">{t.extras.maeVsBaseline}</div>
                  <div className="font-mono text-lg font-bold text-[#2A2F38] tabular-nums mt-0.5">
                    {forecast.holdoutMaeMeals}{' '}
                    <span className="text-xs font-normal text-[#6B7280]">
                      vs {forecast.baselineMaeMeals}
                    </span>
                  </div>
                  <div className="text-[10px] text-[#6B7280]">
                    WAPE {forecast.metrics?.wapePercent ?? '—'}%
                  </div>
                </div>

                <div className="p-3.5">
                  <div className="text-[11px] text-[#6B7280]">{t.extras.coverageLabel}</div>
                  <div className="font-mono text-lg font-bold text-[#154334] tabular-nums mt-0.5">
                    {forecast.observedIntervalCoveragePercent}%
                  </div>
                  <div className="text-[10px] text-[#6B7280]">
                    Split {forecast.split?.training}/{forecast.split?.selection}/
                    {forecast.split?.untouchedTest}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 2. ANALYTICS SUB-PAGE: Precision Trend Chart + Backtest Table + Weekday Segmented Bars */}
      {showAnalytics && (
        <div className="space-y-4">
          {effectiveHistory.length > 0 ? (
            <>
              {/* Top Unboxed KPI Strip + Export / Filter Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-4 pb-1">
                <div className="flex flex-wrap items-baseline gap-x-7 gap-y-2">
                  <div>
                    <div className="text-[11px] font-medium text-[#66756D]">Prepared</div>
                    <div className="font-mono text-lg sm:text-xl font-bold text-[#17231D] tabular-nums leading-tight">
                      {filteredSummary.totalPrepared.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-[#66756D]">Consumed</div>
                    <div className="font-mono text-lg sm:text-xl font-bold text-[#17231D] tabular-nums leading-tight">
                      {filteredSummary.totalConsumed.toLocaleString()}
                    </div>
                  </div>
                  <div>
                    <div className="text-[11px] font-medium text-[#66756D]">Surplus</div>
                    <div className="font-mono text-lg sm:text-xl font-bold text-[#17231D] tabular-nums leading-tight">
                      {filteredSummary.totalSurplus.toLocaleString()}{' '}
                      <span className="text-xs font-medium text-[#66756D]">
                        ({filteredSummary.surplusPercent}%)
                      </span>
                    </div>
                  </div>
                  {forecast?.available && (
                    <>
                      <div>
                        <div className="text-[11px] font-medium text-[#66756D]">MAE</div>
                        <div className="font-mono text-lg sm:text-xl font-bold text-[#17231D] tabular-nums leading-tight">
                          {forecast.holdoutMaeMeals ?? '—'}{' '}
                          <span className="text-xs font-normal text-[#66756D]">
                            (vs {forecast.baselineMaeMeals ?? '—'} baseline)
                          </span>
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] font-medium text-[#66756D]">
                          90% Band Coverage
                        </div>
                        <div className="font-mono text-lg sm:text-xl font-bold text-[#17231D] tabular-nums leading-tight">
                          {forecast.observedIntervalCoveragePercent ?? 0}%
                        </div>
                      </div>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleExportCsv}
                    className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#E2DDD2] bg-white hover:bg-[#F5F1E9] text-[#17231D] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5 text-[#4C5D54]" />
                    <span>{t.extras.exportCsv}</span>
                  </button>

                  <label className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#E2DDD2] bg-white hover:bg-[#F5F1E9] text-[#17231D] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap">
                    <Filter className="w-3.5 h-3.5 text-[#4C5D54]" />
                    <select
                      aria-label="Filter history window"
                      value={historyWindowDays}
                      onChange={(e) => {
                        setHistoryWindowDays(Number(e.target.value) as 14 | 30 | 45 | 90);
                        setHoverIdx(null);
                      }}
                      className="bg-transparent text-xs font-semibold text-[#17231D] focus:outline-none cursor-pointer"
                    >
                      <option value={14}>Filter: Last 14 Days</option>
                      <option value={30}>Filter: Last 30 Days</option>
                      <option value={45}>Filter: Last 45 Days</option>
                      <option value={90}>Filter: All Days</option>
                    </select>
                  </label>
                </div>
              </div>

              {/* Main Line Chart Card */}
              <div className="bg-white border border-[#E6E2D8] rounded-xl p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="space-y-1">
                    <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D]">
                      Daily Prepared vs Consumed
                    </h4>
                    <div className="flex flex-wrap items-center gap-4 text-[11px] text-[#525E58]">
                      <span className="inline-flex items-center gap-1.5 font-medium text-[#17231D]">
                        <span className="w-3.5 h-0.5 bg-[#2B4C65] inline-block" />
                        Prepared
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-3.5 h-0.5 border-t-2 border-dashed border-[#4A5568] inline-block" />
                        Consumed
                      </span>
                      <span className="inline-flex items-center gap-1.5">
                        <span className="w-3 h-2.5 bg-[#2B4C65]/15 border border-[#2B4C65]/25 inline-block" />
                        Surplus
                      </span>
                    </div>
                  </div>

                  {trendChart && (
                    <div className="text-[11px] font-mono text-[#66756D] tabular-nums">
                      Daily tracking · {trendChart.pts.length} data points ·{' '}
                      {formatShortDate(trendChart.pts[0].day)} –{' '}
                      {formatShortDate(trendChart.pts[trendChart.pts.length - 1].day)}
                    </div>
                  )}
                </div>

                {trendChart && (
                  <div className="relative">
                    <svg
                      viewBox={`0 0 ${trendChart.w} ${trendChart.h}`}
                      className="w-full h-auto block select-none"
                      onMouseLeave={() => setHoverIdx(null)}
                    >
                      <defs>
                        <pattern
                          id="surplusHatch"
                          width="6"
                          height="6"
                          patternTransform="rotate(45 0 0)"
                          patternUnits="userSpaceOnUse"
                        >
                          <line
                            x1="0"
                            y1="0"
                            x2="0"
                            y2="6"
                            stroke="#2B4C65"
                            strokeOpacity="0.22"
                            strokeWidth="1.4"
                          />
                        </pattern>
                      </defs>

                      {/* Y-axis horizontal hairline gridlines */}
                      {trendChart.yTicks.map((val) => {
                        const y = trendChart.yAt(val);
                        return (
                          <g key={val}>
                            <line
                              x1={trendChart.padL}
                              y1={y}
                              x2={trendChart.w - trendChart.padR}
                              y2={y}
                              stroke="#ECE8DF"
                              strokeWidth="1"
                            />
                            <text
                              x={trendChart.padL - 8}
                              y={y + 3.5}
                              fontSize="10.5"
                              textAnchor="end"
                              fill="#737B75"
                              fontFamily="ui-monospace, SFMono-Regular, monospace"
                            >
                              {val}
                            </text>
                          </g>
                        );
                      })}

                      {/* Backtest start vertical marker */}
                      {trendChart.backtestStartIdx > 0 && (
                        <g>
                          <line
                            x1={trendChart.xAt(trendChart.backtestStartIdx)}
                            y1={trendChart.padT}
                            x2={trendChart.xAt(trendChart.backtestStartIdx)}
                            y2={trendChart.padT + trendChart.innerH}
                            stroke="#9CA3AF"
                            strokeWidth="1.2"
                            strokeDasharray="4 4"
                          />
                          <text
                            x={trendChart.xAt(trendChart.backtestStartIdx) - 6}
                            y={trendChart.padT + 12}
                            fontSize="10.5"
                            textAnchor="end"
                            fill="#525E58"
                            fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
                          >
                            Backtest start →
                          </text>
                        </g>
                      )}

                      {/* Hatched Surplus Gap Band */}
                      <path d={trendChart.areaBetweenPath} fill="#2B4C65" fillOpacity="0.06" />
                      <path d={trendChart.areaBetweenPath} fill="url(#surplusHatch)" />

                      {/* Prepared (Solid Slate Navy) & Consumed (Dashed Charcoal) */}
                      <path
                        d={trendChart.preparedPath}
                        fill="none"
                        stroke="#2B4C65"
                        strokeWidth="2"
                        strokeLinejoin="round"
                      />
                      <path
                        d={trendChart.consumedPath}
                        fill="none"
                        stroke="#3E4C59"
                        strokeWidth="1.65"
                        strokeDasharray="4 3"
                        strokeLinejoin="round"
                      />

                      {/* Subtle data point markers */}
                      {trendChart.pts.map((p, i) => (
                        <g key={p.day}>
                          <circle
                            cx={trendChart.xAt(i)}
                            cy={trendChart.yAt(p.prepared)}
                            r={hoverIdx === i ? 4.5 : 2.5}
                            fill={hoverIdx === i ? '#17231D' : '#2B4C65'}
                            stroke="#FFFFFF"
                            strokeWidth={hoverIdx === i ? 1.5 : 0.75}
                          />
                          <circle
                            cx={trendChart.xAt(i)}
                            cy={trendChart.yAt(p.consumed)}
                            r={hoverIdx === i ? 4 : 2.1}
                            fill={hoverIdx === i ? '#17231D' : '#3E4C59'}
                            stroke="#FFFFFF"
                            strokeWidth={hoverIdx === i ? 1.5 : 0.6}
                          />
                        </g>
                      ))}

                      {/* X-axis clean date labels */}
                      {trendChart.xLabelIndices.map((idx) => (
                        <text
                          key={idx}
                          x={trendChart.xAt(idx)}
                          y={trendChart.h - 8}
                          fontSize="10.5"
                          textAnchor={
                            idx === 0
                              ? 'start'
                              : idx === trendChart.pts.length - 1
                                ? 'end'
                                : 'middle'
                          }
                          fill="#737B75"
                          fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
                        >
                          {formatShortDate(trendChart.pts[idx]?.day ?? '')}
                        </text>
                      ))}

                      {/* Active vertical crosshair */}
                      {hoverIdx !== null && trendChart.pts[hoverIdx] && (
                        <line
                          x1={trendChart.xAt(hoverIdx)}
                          y1={trendChart.padT}
                          x2={trendChart.xAt(hoverIdx)}
                          y2={trendChart.padT + trendChart.innerH}
                          stroke="#17231D"
                          strokeWidth="1"
                          strokeDasharray="3 3"
                          strokeOpacity="0.45"
                        />
                      )}

                      {/* Full-height hover/tap capture columns */}
                      {trendChart.pts.map((p, i) => {
                        const colW =
                          trendChart.innerW / Math.max(1, trendChart.pts.length - 1);
                        return (
                          <rect
                            key={`hit-${p.day}`}
                            x={trendChart.xAt(i) - colW / 2}
                            y={trendChart.padT}
                            width={colW}
                            height={trendChart.innerH}
                            fill="transparent"
                            className="cursor-crosshair"
                            onMouseEnter={() => setHoverIdx(i)}
                            onClick={() => setHoverIdx(i)}
                          />
                        );
                      })}
                    </svg>

                    {/* Dark Floating Popover Tooltip */}
                    {activePoint && hoverIdx !== null && (
                      <div
                        className="pointer-events-none absolute top-3 z-10 rounded-lg bg-[#16181B] text-white px-3 py-2 text-[11px] font-mono shadow-lg space-y-0.5 min-w-[144px]"
                        style={{
                          left: `${Math.min(
                            78,
                            Math.max(
                              8,
                              (trendChart.xAt(hoverIdx) / trendChart.w) * 100 +
                                (hoverIdx > trendChart.pts.length * 0.65 ? -18 : 2),
                            ),
                          )}%`,
                        }}
                      >
                        <div className="font-sans font-semibold text-white pb-0.5 border-b border-white/15">
                          {formatShortDate(activePoint.day, true)}
                        </div>
                        <div className="flex items-center justify-between gap-3 pt-0.5">
                          <span className="text-white/75">— Prepared:</span>
                          <span className="font-bold tabular-nums">{activePoint.prepared}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-white/75">-- Consumed:</span>
                          <span className="font-bold tabular-nums">{activePoint.consumed}</span>
                        </div>
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-white/75">• Surplus:</span>
                          <span className="font-bold tabular-nums">
                            {Math.max(0, activePoint.prepared - activePoint.consumed)}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Bottom 2-Column Split: Chronological Backtest Table + Weekday Segmented Bars */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-stretch">
                {/* Left 7 cols: Chronological Untouched Backtest */}
                <div className="lg:col-span-7 bg-white border border-[#E6E2D8] rounded-xl p-4 sm:p-5 flex flex-col justify-between space-y-3">
                  <div>
                    <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D]">
                      {t.extras.backtestTitle} ({forecast?.testRows?.length ?? 0} days)
                    </h4>
                    <p className="text-xs text-[#66756D] mt-0.5">
                      Historical predictions vs actual surplus
                    </p>
                  </div>

                  {forecast?.available && forecast.testRows && forecast.testRows.length > 0 ? (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left text-xs tabular-nums">
                        <thead className="text-[#525E58] border-b border-[#E6E2D8]">
                          <tr>
                            <th className="py-2 pr-3 font-semibold">Day</th>
                            <th className="py-2 px-3 text-right font-semibold">Prepared</th>
                            <th className="py-2 px-3 text-right font-semibold">Actual Surp.</th>
                            <th className="py-2 px-3 text-right font-semibold">Pred Surp.</th>
                            <th className="py-2 pl-3 text-right font-semibold">90% Band</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#EFEAE0]">
                          {forecast.testRows.map((row) => (
                            <tr key={row.day} className="hover:bg-[#FAF8F3]">
                              <td className="py-2 pr-3 font-mono text-[#17231D] whitespace-nowrap">
                                {row.day}
                              </td>
                              <td className="py-2 px-3 text-right font-mono text-[#4C5D54]">
                                {row.prepared}
                              </td>
                              <td className="py-2 px-3 text-right font-mono font-bold text-[#17231D]">
                                {row.actualSurplus}
                              </td>
                              <td className="py-2 px-3 text-right font-mono text-[#17231D]">
                                {row.predictedSurplus}
                              </td>
                              <td className="py-2 pl-3 text-right font-mono text-[#4C5D54] whitespace-nowrap">
                                {row.low}–{row.high}{' '}
                                <span className={row.covered ? 'text-[#157A4C]' : 'text-[#DC2626]'}>
                                  {row.covered ? '✓' : '×'}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <div className="py-8 text-center text-xs text-[#66756D]">
                      {forecast.reason || "Import at least 14 days of kitchen history to run an untouched chronological backtest."}
                    </div>
                  )}
                </div>

                {/* Right 5 cols: Weekday Mean Surplus Segmented Tick Bars */}
                <div className="lg:col-span-5 bg-white border border-[#E6E2D8] rounded-xl p-4 sm:p-5 flex flex-col justify-between space-y-3">
                  <div>
                    <h4 className="font-display text-sm sm:text-base font-bold text-[#17231D]">
                      {t.extras.weekdayMeanTitle}
                    </h4>
                    <p className="text-xs text-[#66756D] mt-0.5">
                      Target day highlighted ({WEEKDAY_LABELS[smartFootfall.calendar.weekdayIndex]})
                    </p>
                  </div>

                  <svg
                    viewBox="0 0 400 264"
                    className="w-full h-auto block select-none"
                    role="img"
                    aria-label="Weekday mean surplus segmented horizontal bar chart"
                  >
                    {/* Subtle vertical axis gridlines */}
                    {weekdayAxisTicks.map((tickVal) => {
                      const x = 44 + (tickVal / weekdayAxisMax) * 268;
                      return (
                        <g key={tickVal}>
                          <line
                            x1={x}
                            y1={6}
                            x2={x}
                            y2={232}
                            stroke="#F1EFEA"
                            strokeWidth="1"
                          />
                          <text
                            x={x}
                            y={252}
                            fontSize="10"
                            textAnchor="middle"
                            fill="#737B75"
                            fontFamily="ui-monospace, SFMono-Regular, monospace"
                          >
                            {tickVal}
                          </text>
                        </g>
                      );
                    })}

                    {analysis.weekday.map((w, idx) => {
                      const isTargetDay = w.weekday === smartFootfall.calendar.weekdayIndex;
                      const rowY = 12 + idx * 32;
                      const barW = Math.max(8, (w.meanSurplus / weekdayAxisMax) * 268);
                      const segStep = 6;
                      const segW = 4;
                      const segCount = Math.max(1, Math.floor(barW / segStep));
                      const barColor = isTargetDay ? '#C85332' : '#6E6A63';

                      return (
                        <g key={w.weekday}>
                          <text
                            x={34}
                            y={rowY + 13}
                            fontSize="11.5"
                            fontWeight={isTargetDay ? '700' : '500'}
                            textAnchor="end"
                            fill={isTargetDay ? '#17231D' : '#525E58'}
                            fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
                          >
                            {WEEKDAY_LABELS[w.weekday]}
                          </text>

                          {Array.from({ length: segCount }, (_, sIdx) => (
                            <rect
                              key={sIdx}
                              x={44 + sIdx * segStep}
                              y={rowY + 1}
                              width={segW}
                              height={15}
                              rx={0.5}
                              fill={barColor}
                            />
                          ))}

                          <text
                            x={44 + segCount * segStep + 7}
                            y={rowY + 12.5}
                            fontSize="11"
                            fontWeight={isTargetDay ? '700' : '600'}
                            fill={isTargetDay ? '#17231D' : '#2A2F38'}
                            fontFamily="ui-monospace, SFMono-Regular, monospace"
                          >
                            {w.meanSurplus.toFixed(1)}
                            {isTargetDay && (
                              <tspan
                                dx="6"
                                fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
                                fontSize="10.5"
                                fontWeight="600"
                                fill="#C85332"
                              >
                                Target Day
                              </tspan>
                            )}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                </div>
              </div>

              {analysis.feedback.records.length > 0 && (
                <div className="bg-white border border-[#E6E2D8] rounded-xl p-4 space-y-2">
                  <div className="text-xs font-semibold text-[#154334]">
                    {t.extras.forecastVsActual} · MAE {analysis.feedback.metrics?.mae ?? 0}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                    {analysis.feedback.records.slice(0, 6).map((r) => (
                      <div
                        key={r.forecastId}
                        className="flex items-center justify-between px-3 py-1.5 rounded-lg bg-[#FAF8F3] border border-[#EAE6DD] font-mono"
                      >
                        <span className="text-[#52525B]">{r.day}</span>
                        <span>
                          Pred {r.predicted} vs Act <strong className="text-[#154334]">{r.actual}</strong>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="editorial-card p-8 text-center text-sm text-[#6B7280]">
              No kitchen history rows loaded yet. Load or import CSV rows in the History CSV sub-page.
            </div>
          )}
        </div>
      )}

      {/* 3. HISTORY CSV & DAILY LOGS SUB-PAGE */}
      {showHistory && (
        <div className="editorial-card p-5 space-y-4 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EAE6DD]">
            <div>
              <h4 className="font-display text-base font-bold text-[#154334]">
                Kitchen History CSV & Daily Log ({effectiveHistory.length} days)
              </h4>
              <p className="text-xs text-[#6B7280] mt-0.5">
                {usingSampleBaseline
                  ? 'Showing 90-day synthetic Bengaluru reference ledger (import CSV or log days via Voice & Chat).'
                  : effectiveHistory.some((row) => row.synthetic)
                    ? 'Using stored kitchen history containing synthetic reference records.'
                    : 'Using kitchen history rows stored for this kitchen.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => loadSampleKitchenHistory(restId)}
                className="min-h-[34px] px-3 py-1.5 rounded-lg bg-[#139A78] hover:bg-[#0F8265] text-white text-xs font-semibold cursor-pointer"
              >
                {t.extras.loadSampleCsv}
              </button>

              <label className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#EFF7F4] text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer">
                <Upload className="w-3.5 h-3.5 text-[#139A78]" />
                <span>{t.extras.importCsv}</span>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,text/csv"
                  onChange={handleImportFile}
                  className="sr-only"
                />
              </label>

              <button
                type="button"
                onClick={handleExportCsv}
                disabled={effectiveHistory.length === 0}
                className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#EFF7F4] disabled:opacity-45 text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#139A78]" />
                <span>{t.extras.exportCsv}</span>
              </button>

              {rawHistory.length > 0 && (
                <button
                  type="button"
                  onClick={() => clearKitchenHistory(restId)}
                  className="min-h-[34px] px-3 py-1.5 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] text-[#DC2626] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{t.extras.clearHistory}</span>
                </button>
              )}
            </div>
          </div>

          {csvError && (
            <div className="rounded-lg bg-[#FEF2F2] border border-[#FECACA] px-3 py-2 text-xs text-[#DC2626]">
              {csvError}
            </div>
          )}

          <div className="overflow-x-auto border border-[#EAE6DD] rounded-xl max-h-[420px]">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="bg-[#FAF8F3] text-[#52525B] sticky top-0 border-b border-[#EAE6DD]">
                <tr>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2 text-right">Prepared</th>
                  <th className="px-3 py-2 text-right">Consumed</th>
                  <th className="px-3 py-2 text-right">Surplus</th>
                  <th className="px-3 py-2 text-right">Footfall</th>
                  <th className="px-3 py-2 text-right">Rain (mm)</th>
                  <th className="px-3 py-2 text-right">Scale</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EAE6DD] bg-white">
                {effectiveHistory
                  .slice()
                  .reverse()
                  .slice(0, 60)
                  .map((row) => {
                    const surplus = Math.max(0, row.prepared - row.consumed);
                    return (
                      <tr key={row.day} className="hover:bg-[#FAF8F3]">
                        <td className="px-3 py-2 font-mono font-semibold text-[#2A2F38]">
                          {row.day}
                          {row.holiday && (
                            <span className="ml-1.5 text-[10px] text-[#C86D0B]">· Holiday</span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[#2A2F38]">{row.prepared}</td>
                        <td className="px-3 py-2 text-right font-mono text-[#139A78]">
                          {row.consumed}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-[#EA6C53]">
                          {surplus}
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-[#52525B]">{row.footfall}</td>
                        <td className="px-3 py-2 text-right font-mono text-[#52525B]">{row.rain_mm}</td>
                        <td className="px-3 py-2 text-right font-mono text-[#52525B]">{row.event_scale}x</td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
