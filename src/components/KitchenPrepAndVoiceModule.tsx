import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BarChart3,
  BellRing,
  Calendar,
  CloudRain,
  FileSpreadsheet,
  Mic,
  RefreshCw,
  TrendingUp,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { TRANSLATIONS } from '../i18n/translations';
import { getSampleHistoryRows } from '../lib/kitchenForecast';
import { useKitchenForecast } from '../lib/useKitchenForecast';
import { bengaluruToday } from '../lib/kitchenHistory';
import { computeSmartFootfallEstimate } from '../lib/indianCalendar';
import { KitchenForecastPanel } from './KitchenForecastPanel';
import { KitchenIntakePanel } from './KitchenIntakePanel';
import { SubPageBar } from './SubPageBar';

interface KitchenPrepAndVoiceModuleProps {
  onPrefillStepA: (expectedServings: number) => void;
}

type PrepVoiceSubPage = 'voice' | 'today' | 'forecast' | 'analytics' | 'history';

export const KitchenPrepAndVoiceModule: React.FC<KitchenPrepAndVoiceModuleProps> = ({
  onPrefillStepA,
}) => {
  const { state, setActiveRestaurantId } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const [subPage, setSubPage] = useState<PrepVoiceSubPage>('voice');
  const [todayRainMm, setTodayRainMm] = useState<number>(0);
  const [weatherSource, setWeatherSource] = useState<string>('Open-Meteo · Asia/Kolkata');
  const [weatherLoading, setWeatherLoading] = useState<boolean>(false);

  const areaRestaurants = state.restaurants.filter(
    (r) => r.areaId === state.activeAreaId,
  );
  const activeRestaurant =
    areaRestaurants.find((r) => r.id === state.activeRestaurantId) ??
    areaRestaurants[0];

  const restId = activeRestaurant?.id ?? 'R-01';
  const rawHistory = state.kitchenHistory?.[restId] ?? [];
  const historyCount =
    state.kitchenHistory?.[restId] !== undefined ? rawHistory.length : getSampleHistoryRows().length;
  const voiceTurns = state.intakeMessages?.length ?? 0;

  const todayIso = useMemo(bengaluruToday, []);

  const loadTodayWeather = useCallback(async () => {
    if (!activeRestaurant) return;
    setWeatherLoading(true);
    try {
      const res = await fetch(
        `/api/weather?lat=${activeRestaurant.location.lat}&lng=${activeRestaurant.location.lng}&day=${encodeURIComponent(todayIso)}`,
      );
      if (!res.ok) {
        setWeatherSource('Local weather baseline');
        return;
      }
      const data = (await res.json()) as { rain_mm?: number; source?: string };
      if (typeof data.rain_mm === 'number') {
        setTodayRainMm(data.rain_mm);
        setWeatherSource(data.source || 'Open-Meteo · Asia/Kolkata');
      }
    } catch {
      setWeatherSource('Local weather baseline');
    } finally {
      setWeatherLoading(false);
    }
  }, [activeRestaurant, todayIso]);

  useEffect(() => {
    void loadTodayWeather();
  }, [loadTodayWeather]);

  const prepContext = useMemo(() => {
    if (!activeRestaurant) return null;
    const restHist = state.kitchenHistory?.[activeRestaurant.id];
    const isCustomHistory = Boolean(restHist && restHist.length > 0);
    const history = (restHist ?? getSampleHistoryRows()).filter(row => row.day < todayIso);
    const avgPrepared = Math.round(
      history.reduce((s, r) => s + r.prepared, 0) / Math.max(1, history.length),
    );
    const smart = computeSmartFootfallEstimate(history, todayIso, todayRainMm, state.language);
    return { history, avgPrepared, smart, isCustomHistory };
  }, [activeRestaurant, state.kitchenHistory, todayIso, todayRainMm, state.language]);

  const todayForecast = useKitchenForecast(prepContext?.history ?? [], subPage === 'today' && prepContext ? {
    day: todayIso,
    planned: Math.max(1, prepContext.avgPrepared),
    footfall: Math.round(prepContext.smart.estimatedFootfall),
    rain_mm: todayRainMm,
    event_scale: prepContext.smart.calendar.eventScaleSuggested,
    holiday: prepContext.smart.calendar.isHoliday,
  } : null);

  const todayPrepPlan = useMemo(() => {
    if (!prepContext || !todayForecast.available || todayForecast.predictedConsumption === undefined) return null;
    const { avgPrepared, smart, isCustomHistory, history } = prepContext;
    const predictedCons = todayForecast.predictedConsumption;
    const recommendedPrep = Math.max(30, Math.round(predictedCons * 1.05));
    const expectedSurplusAtAvg = Math.max(0, avgPrepared - predictedCons);
    const wasteCut = Math.max(0, avgPrepared - recommendedPrep);
    return { recommendedPrep, predictedCons, avgPrepared, expectedSurplusAtAvg,
      wasteCut, smart, isCustomHistory: isCustomHistory && !todayForecast.synthetic, historyDays: history.length };
  }, [prepContext, todayForecast]);

  const navItems: {
    id: PrepVoiceSubPage;
    label: string;
    count?: number;
    icon: React.ReactNode;
  }[] = [
    {
      id: 'voice',
      label: 'Voice & Chat Log',
      count: voiceTurns,
      icon: <Mic className="w-3.5 h-3.5" />,
    },
    {
      id: 'forecast',
      label: 'Prep & Surplus Forecast',
      icon: <TrendingUp className="w-3.5 h-3.5" />,
    },
    {
      id: 'today',
      label: "Today's Plan",
      icon: <BellRing className="w-3.5 h-3.5" />,
    },
    {
      id: 'analytics',
      label: 'Trends & Accuracy',
      icon: <BarChart3 className="w-3.5 h-3.5" />,
    },
    {
      id: 'history',
      label: 'History CSV & Logs',
      count: historyCount,
      icon: <FileSpreadsheet className="w-3.5 h-3.5" />,
    },
  ];

  const preFillServings = todayPrepPlan
    ? Math.min(120, todayPrepPlan.expectedSurplusAtAvg)
    : 0;

  return (
    <div className="space-y-4">
      <div className="md:hidden editorial-card px-4 pt-4 pb-0 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="text-[11px] font-semibold text-[#66756D]">
              {activeRestaurant?.neighbourhood} · {t.roles.restaurant}
            </div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#17231D] truncate">
              {t.extras.tabPrepVoice}
            </h2>
            <p className="text-xs text-[#4C5D54]">{t.extras.voiceLoopsToForecast}</p>
          </div>

          <select
            aria-label="Active Kitchen"
            value={activeRestaurant?.id ?? ''}
            onChange={(e) => setActiveRestaurantId(e.target.value)}
            className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#D8D1C2] bg-white text-xs md:text-sm font-semibold text-[#17231D]"
          >
            {areaRestaurants.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name} · {r.neighbourhood}
              </option>
            ))}
          </select>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Forecast and voice assistant pages"
        />
      </div>

      {subPage === 'voice' && (
        <div className="w-full">
          <KitchenIntakePanel restaurant={activeRestaurant} />
        </div>
      )}

      {subPage === 'today' && (
        <div className="w-full editorial-card p-5 sm:p-6 bg-white space-y-5">
          {activeRestaurant && todayPrepPlan ? (
            <>
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="text-[11px] font-medium text-[#66756D] tabular-nums">
                    {todayIso} ·{' '}
                    {todayPrepPlan.isCustomHistory
                      ? `${todayPrepPlan.historyDays}-day verified kitchen ledger`
                      : `${todayPrepPlan.historyDays}-day Bengaluru baseline`}
                  </div>
                  <h3 className="font-display text-lg font-bold text-[#154334]">
                    {t.extras.prepAdvisoryTitle} · {activeRestaurant.name}
                  </h3>
                  <p className="text-xs text-[#4C5D54]">
                    Daily kitchen prep sizing using Bengaluru live weather, Indian calendar, and historical footfall.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => void loadTodayWeather()}
                  disabled={weatherLoading}
                  className="min-h-[36px] px-3 py-1.5 rounded-lg border border-[#C6E6DA] bg-[#EFF7F4] hover:bg-[#DCF1E9] disabled:opacity-60 text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0"
                >
                  <RefreshCw
                    className={`w-3.5 h-3.5 text-[#139A78] ${weatherLoading ? 'animate-spin' : ''}`}
                  />
                  <span>{t.extras.reSyncLive}</span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-[#EAE6DD] border-y border-[#EAE6DD] py-4">
                <div className="pb-3 md:pb-0 md:pr-5 space-y-1">
                  <div className="text-[11px] font-medium text-[#4C5D54]">
                    {t.extras.prepCookToday}
                  </div>
                  <div className="font-mono text-2xl font-bold text-[#154334] tabular-nums">
                    ~{todayPrepPlan.recommendedPrep} {t.common.meals}
                  </div>
                  <div className="text-[11px] font-medium text-[#139A78] tabular-nums">
                    {todayPrepPlan.wasteCut > 0
                      ? `-${todayPrepPlan.wasteCut} ${t.extras.prepSurplusSaved}`
                      : `${t.extras.prepVsUsual} ${todayPrepPlan.avgPrepared}`}
                  </div>
                </div>

                <div className="py-3 md:py-0 md:px-5 space-y-1">
                  <div className="text-[11px] font-medium text-[#66756D] inline-flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[#EA6C53]" />
                    <span>Indian Calendar</span>
                  </div>
                  <div className="text-sm font-bold text-[#17231D] truncate">
                    {todayPrepPlan.smart.calendar.festivalName ||
                      todayPrepPlan.smart.calendar.weekdayName}
                  </div>
                  <div className="text-[11px] text-[#4C5D54] tabular-nums">
                    {t.extras.expectedFootfall}:{' '}
                    <strong className="font-mono text-[#17231D]">
                      {todayPrepPlan.smart.estimatedFootfall}
                    </strong>{' '}
                    · {todayPrepPlan.smart.calendar.seasonTag}
                  </div>
                </div>

                <div className="pt-3 md:pt-0 md:pl-5 space-y-1">
                  <div className="text-[11px] font-medium text-[#66756D] inline-flex items-center gap-1.5">
                    <CloudRain className="w-3.5 h-3.5 text-[#139A78]" />
                    <span>Live Rainfall</span>
                  </div>
                  <div className="font-mono text-2xl font-bold text-[#17231D] tabular-nums">
                    {weatherLoading ? '—' : `${todayRainMm} mm`}
                  </div>
                  <div className="text-[11px] text-[#66756D] truncate" title={todayPrepPlan.smart.explanation}>
                    {weatherSource} · {todayPrepPlan.smart.explanation}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-xs text-[#4C5D54] tabular-nums">
                  Projected pre-close surplus at usual prep ({todayPrepPlan.avgPrepared}):{' '}
                  <strong className="font-mono text-[#17231D]">
                    ~{todayPrepPlan.expectedSurplusAtAvg} {t.common.servings}
                  </strong>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => onPrefillStepA(preFillServings)}
                    disabled={preFillServings <= 0}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <span>
                      {t.extras.prepPrefillBtn} ({preFillServings})
                    </span>
                    <ArrowRight className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setSubPage('forecast')}
                    className="min-h-[42px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-xs sm:text-sm font-semibold inline-flex items-center gap-2 cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                  >
                    <TrendingUp className="w-4 h-4" />
                    <span>Jump to Forecast</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="py-10 text-center text-sm text-[#6B7280]">
              {activeRestaurant ? todayForecast.reason : 'Select an active kitchen to view today’s prep plan.'}
            </div>
          )}
        </div>
      )}

      {(subPage === 'forecast' || subPage === 'analytics' || subPage === 'history') && (
        <KitchenForecastPanel
          restaurant={activeRestaurant}
          onPrefillStepA={onPrefillStepA}
          activeSection={subPage}
        />
      )}
    </div>
  );
};
