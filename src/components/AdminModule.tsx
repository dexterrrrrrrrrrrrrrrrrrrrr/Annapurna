import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  Bot,
  Box,
  CheckCircle2,
  History,
  Play,
  Receipt,
  Route as RouteIcon,
  ScanLine,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import {
  TRANSLATIONS,
  localizeDiet,
  localizeDietNeed,
  localizeStage,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { StatusIndicator } from './StatusIndicator';
import { CustodyModal } from './CustodyModal';
import { BillQrModal } from './BillQrModal';
import { SubPageBar } from './SubPageBar';
import { ShelterRoutePlannerPanel } from './ShelterRoutePlannerPanel';
import { AdminBrainPanel } from './AdminBrainPanel';

interface AdminModuleProps {
  onOpenTwin: (batchId: string) => void;
  onJumpToMap: (dispatch?: boolean) => void;
}

type AdminSubPage =
  | 'brain'
  | 'overview'
  | 'planner'
  | 'override'
  | 'matches'
  | 'audit'
  | 'registry';

export const AdminModule: React.FC<AdminModuleProps> = ({
  onOpenTwin,
  onJumpToMap,
}) => {
  const {
    state,
    referenceTimeMs,
    openBatchTwin,
    runAutoMatching,
    adminOverrideMatch,
    acknowledgeAlarm,
    startEveningSimulation,
    verifyParticipant,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const [subPage, setSubPage] = useState<AdminSubPage>('brain');
  const [custodyBatchId, setCustodyBatchId] = useState<string | null>(null);
  const [billTarget, setBillTarget] = useState<{ batchId: string; tab?: 'bill' | 'verify' } | null>(null);

  // Admin Override Form state
  const [overrideBatchId, setOverrideBatchId] = useState<string>(
    state.batches.find((b) => b.stage === 'Confirmed')?.id ?? state.batches[0]?.id ?? '',
  );
  const [overrideReqId, setOverrideReqId] = useState<string>(
    state.requests.find((r) => r.status !== 'Delivered')?.id ?? state.requests[0]?.id ?? '',
  );
  const [overrideServings, setOverrideServings] = useState<number>(20);
  const [overrideReason, setOverrideReason] = useState<string>(
    'Senior residence early dinner priority',
  );
  const [overrideError, setOverrideError] = useState<string>('');

  // History inspector batch selector
  const [historyBatchId, setHistoryBatchId] = useState<string>(
    state.batches[0]?.id ?? 'B-101',
  );

  // Live KPI Calculations
  const metrics = useMemo(() => {
    const servingsRescued = state.batches
      .filter((b) => b.stage !== 'Expected' && b.stage !== 'Expired' && b.stage !== 'Cancelled')
      .reduce((sum, b) => sum + b.confirmedServings, 0);

    const peopleServed = state.deliveries
      .filter((j) => j.status === 'Delivered')
      .reduce((sum, j) => sum + j.servings, 0);

    const foodExpiredServings = state.batches
      .filter((b) => b.stage === 'Expired')
      .reduce((sum, b) => sum + (b.confirmedServings || b.expectedServings), 0);

    const activeDriversCount = state.drivers.filter(
      (d) => d.status === 'On Delivery' || d.status === 'Alerted',
    ).length;

    const completedWithTime = state.deliveries.filter(
      (j) => j.status === 'Delivered' && typeof j.actualDurationMinutes === 'number',
    );
    const avgDeliveryMin =
      completedWithTime.length > 0
        ? Math.round(
            completedWithTime.reduce(
              (s, j) => s + (j.actualDurationMinutes ?? 20),
              0,
            ) / completedWithTime.length,
          )
        : 21;

    const unmetReqs = state.requests.filter(
      (r) => r.status !== 'Delivered' && r.servingsNeeded > r.servingsAllocated,
    );
    const unmetServings = unmetReqs.reduce(
      (s, r) => s + Math.max(0, r.servingsNeeded - r.servingsAllocated),
      0,
    );

    return {
      servingsRescued,
      peopleServed,
      foodExpiredServings,
      activeDriversCount,
      avgDeliveryMin,
      unmetCount: unmetReqs.length,
      unmetServings,
    };
  }, [state.batches, state.deliveries, state.drivers, state.requests]);

  const unacknowledgedAlarms = useMemo(
    () => state.alarms.filter((a) => !a.acknowledged).length,
    [state.alarms],
  );

  const inspectedBatch =
    state.batches.find((b) => b.id === historyBatchId) ?? state.batches[0];

  const handleOverrideSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setOverrideError('');
    const res = adminOverrideMatch({
      batchId: overrideBatchId,
      requestId: overrideReqId,
      servings: Math.max(1, overrideServings),
      reason: overrideReason,
    });
    if (!res.ok) {
      setOverrideError(res.error ?? 'Blocked by hard safety rules.');
    }
  };

  const navItems: {
    id: AdminSubPage;
    label: string;
    count?: number;
    accent?: 'green' | 'amber' | 'red';
    icon: React.ReactNode;
  }[] = [
    {
      id: 'brain',
      label: 'Allocation Brain',
      count: metrics.unmetCount,
      accent: metrics.unmetCount > 0 ? 'amber' : 'green',
      icon: <Bot className="w-3.5 h-3.5" />,
    },
    {
      id: 'overview',
      label: 'KPIs & Safety Alarms',
      count: unacknowledgedAlarms,
      accent: unacknowledgedAlarms > 0 ? 'red' : 'green',
      icon: <AlertOctagon className="w-3.5 h-3.5" />,
    },
    {
      id: 'planner',
      label: 'Route Planner',
      count: metrics.unmetCount,
      accent: metrics.unmetCount > 0 ? 'amber' : 'green',
      icon: <RouteIcon className="w-3.5 h-3.5" />,
    },
    {
      id: 'override',
      label: 'Manual Override Form',
      icon: <ShieldCheck className="w-3.5 h-3.5" />,
    },
    {
      id: 'matches',
      label: 'Matching Decisions',
      count: state.matches.length,
      accent: 'green',
      icon: <Sparkles className="w-3.5 h-3.5" />,
    },
    {
      id: 'audit',
      label: 'Batch History & Logs',
      count: state.logs.length,
      icon: <History className="w-3.5 h-3.5" />,
    },
    {
      id: 'registry',
      label: 'Verified Registry',
      count: state.restaurants.length + state.centres.length + state.drivers.length,
      icon: <CheckCircle2 className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Header & Quick Actions + Sub-Page Tabs */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38]">
              {t.admin.heading}
            </h2>
            <p className="text-xs text-[#6B7280] mt-0.5">{t.admin.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setBillTarget({ batchId: '__VERIFY__', tab: 'verify' })}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span>{t.extras.verifyBillQrBtn}</span>
            </button>

            <button
              type="button"
              onClick={runAutoMatching}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#EFF7F4] text-[#154334] text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#139A78]" />
              <span>{t.admin.runAutoMatch}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                startEveningSimulation();
                onJumpToMap();
              }}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{t.nav.eveningSim}</span>
            </button>
          </div>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Operations control pages"
        />
      </div>

      {/* SUB-PAGE 0: Central Allocation Brain */}
      {subPage === 'brain' && (
        <AdminBrainPanel
          onOpenTwin={onOpenTwin}
          onJumpToMap={onJumpToMap}
          onOpenRoutePlanner={() => setSubPage('planner')}
        />
      )}

      {/* SUB-PAGE 1: KPIs & Safety Alarms */}
      {subPage === 'overview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.servingsRescued}</div>
              <div className="font-mono text-2xl font-bold text-[#154334] mt-1 tabular-nums">
                {metrics.servingsRescued}
              </div>
              <div className="text-[11px] text-[#6B7280]">{t.common.confirmed}</div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.peopleServed}</div>
              <div className="font-mono text-2xl font-bold text-[#139A78] mt-1 tabular-nums">
                {metrics.peopleServed}
              </div>
              <div className="text-[11px] text-[#6B7280]">{t.landing.served}</div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.foodExpired}</div>
              <div className="font-mono text-2xl font-bold text-[#B91C1C] mt-1 tabular-nums">
                {metrics.foodExpiredServings}
              </div>
              <div className="text-[11px] text-[#6B7280]">{t.common.expired}</div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.activeDrivers}</div>
              <div className="font-mono text-2xl font-bold text-[#2A2F38] mt-1 tabular-nums">
                {metrics.activeDriversCount}/{state.drivers.length}
              </div>
              <div className="text-[11px] text-[#6B7280]">{t.common.active}</div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.avgDeliveryTime}</div>
              <div className="font-mono text-2xl font-bold text-[#154334] mt-1 tabular-nums">
                {metrics.avgDeliveryMin}m
              </div>
              <div className="text-[11px] text-[#6B7280]">&lt; 35m</div>
            </div>

            <div className="bg-white border border-[#EAE6DD] rounded-xl p-3.5">
              <div className="text-xs text-[#6B7280] truncate">{t.admin.unmetRequests}</div>
              <div className="font-mono text-2xl font-bold text-[#B45309] mt-1 tabular-nums">
                {metrics.unmetCount}
              </div>
              <div className="text-[11px] text-[#6B7280] tabular-nums truncate">
                {metrics.unmetServings} {t.areaPool.openLabel}
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#FCA5A5] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between pb-2 border-b border-[#FEE2E2]">
              <h3 className="font-display text-base font-bold text-[#B91C1C] inline-flex items-center gap-2">
                <AlertOctagon className="w-5 h-5" />
                <span>
                  {t.admin.safetyAlarms} ({unacknowledgedAlarms} {t.admin.unacknowledged})
                </span>
              </h3>
            </div>
            {state.alarms.length === 0 ? (
              <p className="text-xs text-[#71717A] py-4">No active safety or dispatch alarms.</p>
            ) : (
              <div className="divide-y divide-[#FEE2E2]">
                {state.alarms.map((alm) => (
                  <div
                    key={alm.id}
                    className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-bold text-[#991B1B]">{alm.title}</div>
                      <div className="text-[#52525B]">{alm.message}</div>
                    </div>
                    {!alm.acknowledged ? (
                      <button
                        type="button"
                        onClick={() => acknowledgeAlarm(alm.id)}
                        className="min-h-[36px] px-3 py-1 rounded-lg bg-[#FEF2F2] border border-[#FCA5A5] text-[#B91C1C] font-semibold cursor-pointer"
                      >
                        {t.admin.acknowledge}
                      </button>
                    ) : (
                      <span className="text-[#71717A]">{t.admin.acknowledged}</span>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUB-PAGE: Multi-Stop Route Planner */}
      {subPage === 'planner' && (
        <ShelterRoutePlannerPanel
          onOpenTwin={onOpenTwin}
          onDispatched={() => onJumpToMap(true)}
        />
      )}

      {/* SUB-PAGE 2: Standalone Manual Override Form */}
      {subPage === 'override' && (
        <form
          onSubmit={handleOverrideSubmit}
          className="w-full bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-4"
        >
          <div className="pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-lg font-bold text-[#2A2F38]">
              {t.admin.overrideTitle}
            </h3>
            <p className="text-xs text-[#52525B] mt-1">{t.admin.overrideSub}</p>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
              {t.admin.selectBatch}
            </label>
            <select
              value={overrideBatchId}
              onChange={(e) => setOverrideBatchId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm font-medium text-[#2A2F38]"
            >
              {state.batches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.id} · {b.restaurantName} ({localizeDiet(b.diet, state.language)},{' '}
                  {Math.max(0, b.confirmedServings - b.allocatedServings)} {t.common.free},{' '}
                  {localizeStage(b.stage, state.language)})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
              {t.admin.selectRequest}
            </label>
            <select
              value={overrideReqId}
              onChange={(e) => setOverrideReqId(e.target.value)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm font-medium text-[#2A2F38]"
            >
              {state.requests.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.id} · {r.centreName} ({localizeDietNeed(r.dietNeed, state.language)},{' '}
                  {Math.max(0, r.servingsNeeded - r.servingsAllocated)} {t.areaPool.openLabel})
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                {t.admin.servingsAllocate}
              </label>
              <input
                type="number"
                min={1}
                max={200}
                value={overrideServings}
                onChange={(e) => setOverrideServings(Number(e.target.value))}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums text-[#2A2F38]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                {t.admin.overrideReason}
              </label>
              <input
                type="text"
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38]"
              />
            </div>
          </div>

          {overrideError && (
            <div className="rounded-lg bg-[#FEF2F2] border border-[#FCA5A5] p-3 text-xs font-semibold text-[#B91C1C]">
              {overrideError}
            </div>
          )}

          <button
            type="submit"
            className="w-full min-h-[46px] px-4 py-2.5 rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{t.admin.validateOverrideBtn}</span>
          </button>
        </form>
      )}

      {/* SUB-PAGE 3: Matching Decisions */}
      {subPage === 'matches' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between pb-3 border-b border-[#EAE6DD]">
            <div>
              <h3 className="font-display text-base font-bold text-[#2A2F38]">
                {t.admin.matchingDecisions}
              </h3>
              <p className="text-xs text-[#52525B]">{t.admin.matchingWeights}</p>
            </div>
            <span className="font-mono text-xs text-[#6B7280] tabular-nums">
              {state.matches.length} {t.admin.matchesCount}
            </span>
          </div>

          {state.matches.length === 0 ? (
            <p className="text-xs text-[#6B7280] py-6 text-center">No allocation matches recorded yet.</p>
          ) : (
            <div className="divide-y divide-[#EAE6DD]">
              {state.matches.map((m) => (
                <div key={m.id} className="py-3.5 space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="font-mono font-bold text-[#154334]">
                      {m.id} · {m.batchId} · {m.servings} {t.common.servings} ·{' '}
                      {m.routeMode === 'direct' ? t.areaPool.directPriority : t.areaPool.viaHubRecheck}
                    </div>
                    <span className="font-mono font-bold text-[#139A78] tabular-nums">
                      {m.score.total}/100
                    </span>
                  </div>
                  <p className="text-xs text-[#52525B] leading-relaxed">{m.explanation}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* SUB-PAGE 4: Batch Lifecycle History + Live Activity Log */}
      {subPage === 'audit' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-6 bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-display text-base font-bold text-[#2A2F38] inline-flex items-center gap-2">
                <History className="w-4.5 h-4.5 text-[#154334]" />
                <span>{t.admin.fullBatchHistory}</span>
              </h3>
              <select
                value={inspectedBatch?.id ?? ''}
                onChange={(e) => setHistoryBatchId(e.target.value)}
                className="min-h-[38px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono text-[#2A2F38]"
              >
                {state.batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.id} · {b.restaurantName} ({localizeStage(b.stage, state.language)})
                  </option>
                ))}
              </select>
            </div>

            {inspectedBatch && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-[#FAF8F3] border border-[#EAE6DD] rounded-lg p-3">
                  <div className="text-[#2A2F38]">
                    <span className="font-mono font-bold text-[#154334]">{inspectedBatch.id}</span> ·{' '}
                    <strong>{localizeStage(inspectedBatch.stage, state.language)}</strong> ·{' '}
                    {inspectedBatch.dishSummary}
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusIndicator
                      status={evaluateBatchSpoilage(inspectedBatch, referenceTimeMs).status}
                      compact
                    />
                    <button
                      type="button"
                      onClick={() => {
                        openBatchTwin(inspectedBatch.id);
                        onOpenTwin(inspectedBatch.id);
                      }}
                      className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Box className="w-3.5 h-3.5" />
                      <span>{t.common.inspect3d}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setBillTarget({ batchId: inspectedBatch.id, tab: 'bill' })}
                      className="font-semibold text-[#139A78] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Receipt className="w-3.5 h-3.5" />
                      <span>{t.extras.billQrBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustodyBatchId(inspectedBatch.id)}
                      className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5" />
                      <span>{t.extras.custodyAudit}</span>
                    </button>
                  </div>
                </div>

                <ol className="space-y-2.5">
                  {inspectedBatch.history.map((h, i) => (
                    <li key={`${h.timestamp}-${i}`} className="flex items-start gap-2.5 text-xs">
                      <CheckCircle2 className="w-4 h-4 text-[#139A78] shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-[#2A2F38]">
                          {localizeStage(h.stage, state.language)} ·{' '}
                          <span className="font-normal text-[#52525B]">{h.actor}</span>
                        </div>
                        <div className="text-[#52525B]">{h.note}</div>
                        <div className="font-mono text-[10px] text-[#6B7280]">
                          {new Date(h.timestamp).toLocaleTimeString()}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </div>

          <div className="lg:col-span-6 bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-[#2A2F38]">
                {t.admin.activityLog}
              </h3>
              <span className="font-mono text-xs text-[#6B7280] tabular-nums">
                {state.logs.length} {t.admin.eventsCount}
              </span>
            </div>

            <div className="divide-y divide-[#EAE6DD] max-h-[460px] overflow-y-auto pr-1">
              {state.logs.map((entry) => (
                <div key={entry.id} className="py-2.5 text-xs space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-[#154334]">
                      {entry.action}{' '}
                      <span className="font-normal text-[#6B7280]">· {entry.role}</span>
                    </span>
                    <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                      {new Date(entry.timestamp).toLocaleTimeString([], {
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit',
                      })}
                    </span>
                  </div>
                  <p className="text-[#52525B]">{entry.detail}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* SUB-PAGE 5: Verified Participants Registry */}
      {subPage === 'registry' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
            <h3 className="font-display text-base font-bold text-[#2A2F38] inline-flex items-center gap-2">
              <ShieldCheck className="w-4.5 h-4.5 text-[#139A78]" />
              <span>{t.extras.verifiedRegistry}</span>
            </h3>
            <span className="font-mono text-xs text-[#6B7280] tabular-nums">
              {state.restaurants.length + state.centres.length + state.drivers.length}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {[
              {
                kind: 'restaurant' as const,
                title: t.roles.restaurant,
                items: state.restaurants.map((r) => ({
                  id: r.id,
                  name: r.name,
                  sub: r.neighbourhood,
                  verified: r.verified !== false,
                })),
              },
              {
                kind: 'centre' as const,
                title: t.roles.centre,
                items: state.centres.map((c) => ({
                  id: c.id,
                  name: c.name,
                  sub: c.neighbourhood,
                  verified: c.verified !== false,
                })),
              },
              {
                kind: 'driver' as const,
                title: t.roles.driver,
                items: state.drivers.map((d) => ({
                  id: d.id,
                  name: d.name,
                  sub: d.vehicle,
                  verified: d.verified !== false,
                })),
              },
            ].map((col) => (
              <div
                key={col.kind}
                className="rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] p-3 space-y-2"
              >
                <div className="text-xs font-bold text-[#154334] pb-1 border-b border-[#EAE6DD]">
                  {col.title} ({col.items.length})
                </div>
                <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-0.5">
                  {col.items.map((item) => (
                    <div
                      key={item.id}
                      className="flex items-center justify-between gap-2 bg-white border border-[#EAE6DD] rounded-lg px-2.5 py-2 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[#2A2F38] truncate">{item.name}</div>
                        <div className="text-[10px] text-[#6B7280] truncate">{item.sub}</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => verifyParticipant(col.kind, item.id, !item.verified)}
                        title={t.extras.verifyToggle}
                        className={`px-2 py-1 rounded-md text-[10px] font-bold shrink-0 cursor-pointer transition-colors ${
                          item.verified
                            ? 'bg-[#EFF7F4] text-[#154334] border border-[#C6E6DA] hover:bg-[#DCF1E9]'
                            : 'bg-[#FEF2F2] text-[#B91C1C] border border-[#FCA5A5] hover:bg-[#FEE2E2]'
                        }`}
                      >
                        {item.verified ? t.extras.verifiedBadge : t.extras.unverifiedBadge}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <CustodyModal
        batchId={custodyBatchId}
        actorRole="admin"
        onClose={() => setCustodyBatchId(null)}
      />

      <BillQrModal
        batchId={billTarget?.batchId ?? null}
        initialTab={billTarget?.tab}
        onClose={() => setBillTarget(null)}
      />
    </div>
  );
};
