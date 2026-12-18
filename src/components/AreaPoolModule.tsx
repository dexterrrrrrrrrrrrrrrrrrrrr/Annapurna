import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Box,
  CheckCircle2,
  Map as MapIcon,
  Play,
  Route as RouteIcon,
  Search,
  Warehouse,
  Zap,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { BENGALURU_AREAS } from '../store/dataAccess';
import {
  TRANSLATIONS,
  localizeAreaName,
  localizeCentreType,
  localizeDiet,
  localizeDietNeed,
  localizeStage,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import {
  filterPoolBatches,
  previewAllocationCompatibility,
  selectPoolReadyBatches,
  summarizeAreaPool,
  summarizeAreaPoolBreakdown,
} from '../lib/poolMetrics';
import { solveShelterRoutePlan } from '../lib/routePlannerEngine';
import { StatusIndicator } from './StatusIndicator';
import { SubPageBar } from './SubPageBar';
import { ShelterRoutePlannerPanel } from './ShelterRoutePlannerPanel';

interface AreaPoolModuleProps {
  onOpenTwin: (batchId: string) => void;
  onOpenMap?: (dispatch?: boolean) => void;
}

type PoolSubPage = 'pool' | 'planner' | 'allocate';

export const AreaPoolModule: React.FC<AreaPoolModuleProps> = ({
  onOpenTwin,
  onOpenMap,
}) => {
  const {
    state,
    referenceTimeMs,
    setActiveAreaId,
    openBatchTwin,
    runAutoMatching,
    adminOverrideMatch,
    startHubPoolSimulation,
  } = useAnnaSeva();

  const t = TRANSLATIONS[state.language];
  const lang = state.language;

  const [subPage, setSubPage] = useState<PoolSubPage>('pool');
  const [dietFilter, setDietFilter] = useState<'all' | 'veg' | 'non-veg' | 'urgent'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [overrideBatchId, setOverrideBatchId] = useState<string>('');
  const [overrideRequestId, setOverrideRequestId] = useState<string>('');
  const [overrideServings, setOverrideServings] = useState<number>(25);
  const [overrideReason, setOverrideReason] = useState<string>('Priority Hub Pool dispatch');
  const [overrideError, setOverrideError] = useState<string>('');

  const activeArea =
    BENGALURU_AREAS.find((a) => a.id === state.activeAreaId) ?? BENGALURU_AREAS[0];
  const activeHub =
    state.hubs.find((h) => h.areaId === state.activeAreaId) ?? state.hubs[0];

  const areaBatches = useMemo(
    () => state.batches.filter((b) => b.areaId === state.activeAreaId),
    [state.batches, state.activeAreaId],
  );

  const areaRequests = useMemo(
    () => state.requests.filter((r) => r.areaId === state.activeAreaId),
    [state.requests, state.activeAreaId],
  );

  const enrichedBatches = useMemo(
    () =>
      areaBatches.map((batch) => ({
        batch,
        spoilage: evaluateBatchSpoilage(batch, referenceTimeMs),
      })),
    [areaBatches, referenceTimeMs],
  );

  const poolReadyBatches = useMemo(
    () => selectPoolReadyBatches(enrichedBatches),
    [enrichedBatches],
  );

  const filteredPoolBatches = useMemo(
    () => filterPoolBatches(poolReadyBatches, dietFilter, searchQuery),
    [poolReadyBatches, dietFilter, searchQuery],
  );

  const summary = useMemo(
    () => summarizeAreaPool(poolReadyBatches, areaRequests),
    [poolReadyBatches, areaRequests],
  );

  const breakdown = useMemo(
    () => summarizeAreaPoolBreakdown(poolReadyBatches, areaRequests),
    [poolReadyBatches, areaRequests],
  );

  const unallocatedBatches = useMemo(
    () =>
      poolReadyBatches.filter(
        ({ batch }) => batch.confirmedServings - batch.allocatedServings > 0,
      ),
    [poolReadyBatches],
  );

  const openRequests = useMemo(
    () =>
      areaRequests.filter(
        (r) => r.servingsNeeded - r.servingsAllocated > 0 && r.status !== 'Delivered',
      ),
    [areaRequests],
  );

  const effectiveOverrideBatchId =
    overrideBatchId && unallocatedBatches.some((b) => b.batch.id === overrideBatchId)
      ? overrideBatchId
      : unallocatedBatches[0]?.batch.id ?? '';

  const effectiveOverrideRequestId =
    overrideRequestId && openRequests.some((r) => r.id === overrideRequestId)
      ? overrideRequestId
      : openRequests[0]?.id ?? '';

  const selectedBatchObj = unallocatedBatches.find(
    (b) => b.batch.id === effectiveOverrideBatchId,
  )?.batch;
  const selectedRequestObj = openRequests.find(
    (r) => r.id === effectiveOverrideRequestId,
  );
  const selectedRestaurantObj = selectedBatchObj
    ? state.restaurants.find((r) => r.id === selectedBatchObj.restaurantId)
    : undefined;
  const selectedCentreObj = selectedRequestObj
    ? state.centres.find((c) => c.id === selectedRequestObj.centreId)
    : undefined;

  const allocPreview = useMemo(
    () =>
      previewAllocationCompatibility({
        batch: selectedBatchObj,
        request: selectedRequestObj,
        restaurant: selectedRestaurantObj,
        centre: selectedCentreObj,
        hub: activeHub,
        referenceTimeMs,
      }),
    [
      selectedBatchObj,
      selectedRequestObj,
      selectedRestaurantObj,
      selectedCentreObj,
      activeHub,
      referenceTimeMs,
    ],
  );

  const handleDirectOverride = (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveOverrideBatchId || !effectiveOverrideRequestId) {
      setOverrideError(t.areaPool.noFreeBatches);
      return;
    }
    const res = adminOverrideMatch({
      batchId: effectiveOverrideBatchId,
      requestId: effectiveOverrideRequestId,
      servings: Math.max(1, Number(overrideServings) || 10),
      reason: overrideReason,
    });
    if (!res.ok) {
      setOverrideError(res.error ?? 'Could not allocate batch.');
    } else {
      setOverrideError('');
    }
  };

  const plannedRoutesCount = useMemo(
    () =>
      solveShelterRoutePlan({
        batches: state.batches,
        requests: state.requests,
        restaurants: state.restaurants,
        centres: state.centres,
        hubs: state.hubs,
        drivers: state.drivers,
        referenceTimeMs,
        options: {
          areaId: state.activeAreaId,
          objective: 'balanced',
          maxStopsPerRoute: 3,
          vehicleCapacityServings: 120,
          includeMatchedQueued: true,
          activeDeliveries: state.deliveries,
        },
      }).summary.routesCount,
    [
      state.batches,
      state.requests,
      state.restaurants,
      state.centres,
      state.hubs,
      state.drivers,
      state.deliveries,
      state.activeAreaId,
      referenceTimeMs,
    ],
  );

  const navItems: {
    id: PoolSubPage;
    label: string;
    count: number;
    accent?: 'green' | 'amber';
    icon: React.ReactNode;
  }[] = [
    {
      id: 'pool',
      label: 'Pool Stock',
      count: poolReadyBatches.length,
      accent: 'green',
      icon: <Warehouse className="w-3.5 h-3.5" />,
    },
    {
      id: 'planner',
      label: 'Route Planner',
      count: plannedRoutesCount,
      accent:
        plannedRoutesCount > 0 || breakdown.criticalBatchesCount > 0 ? 'amber' : 'green',
      icon: <RouteIcon className="w-3.5 h-3.5" />,
    },
    {
      id: 'allocate',
      label: 'Direct Allocate',
      count: openRequests.length,
      accent: openRequests.length > 0 ? 'amber' : 'green',
      icon: <ArrowRight className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Crisp Area Pool Header + 3-Tab Navigation */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="text-[11px] text-[#6B7280] truncate">
              {activeHub?.name} · {localizeAreaName(activeArea.id, activeArea.name, lang)}
            </div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38] leading-tight truncate">
              {t.areaPool.title}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={state.activeAreaId}
              onChange={(e) => setActiveAreaId(e.target.value)}
              aria-label={t.landing.neighbourhood}
              className="min-h-[38px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
            >
              {BENGALURU_AREAS.map((area) => (
                <option key={area.id} value={area.id}>
                  {localizeAreaName(area.id, area.name, lang)}
                </option>
              ))}
            </select>

            {onOpenMap && (
              <button
                type="button"
                onClick={() => onOpenMap()}
                className="min-h-[38px] px-3 py-1 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-xs font-semibold text-[#154334] inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                <MapIcon className="w-3.5 h-3.5 text-[#139A78]" />
                <span>{t.areaPool.mapBtn}</span>
              </button>
            )}

            <button
              type="button"
              onClick={runAutoMatching}
              className="min-h-[38px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Zap className="w-3.5 h-3.5" />
              <span>{t.areaPool.runSmartMatch}</span>
            </button>
          </div>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Area pool sections"
        />
      </div>

      {/* TAB 1: Pool Stock + Supply-Demand Balance */}
      {subPage === 'pool' && (
        <div className="space-y-4">
          {/* Supply-vs-Demand Telemetry Strip */}
          <div className="bg-white border border-[#EAE6DD] rounded-xl grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#EAE6DD]">
            <div className="p-4 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6B7280]">
                Free Pool Stock
              </div>
              <div className="font-mono text-xl font-bold text-[#139A78] tabular-nums">
                {summary.freeServings}{' '}
                <span className="text-xs font-normal text-[#6B7280]">
                  / {summary.confirmedServings} {t.common.servShort}
                </span>
              </div>
              <div className="text-[11px] font-mono text-[#52525B] tabular-nums">
                Veg {breakdown.vegFreeServings} · Non-Veg {breakdown.nonVegFreeServings}
              </div>
            </div>

            <div className="p-4 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6B7280]">
                Open Shelter Demand
              </div>
              <div className="font-mono text-xl font-bold text-[#EA6C53] tabular-nums">
                {summary.openDemandServings}{' '}
                <span className="text-xs font-normal text-[#6B7280]">
                  ({openRequests.length} shelters)
                </span>
              </div>
              <div className="text-[11px] font-mono text-[#52525B] tabular-nums">
                Veg {breakdown.vegDemandServings} · Flex {breakdown.flexibleDemandServings}
              </div>
            </div>

            <div className="p-4 space-y-1.5">
              <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-[#6B7280]">
                <span>Pool Demand Coverage</span>
                <span className="font-mono text-[#154334] tabular-nums">
                  {breakdown.demandCoveragePct}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-[#F3EFE6] overflow-hidden">
                <div
                  className="h-full bg-[#139A78] transition-all duration-300"
                  style={{ width: `${breakdown.demandCoveragePct}%` }}
                />
              </div>
              <div className="text-[11px] font-mono text-[#52525B] tabular-nums">
                {breakdown.matchedQueuedServings > 0
                  ? `${breakdown.matchedQueuedServings} serv queued for pickup`
                  : `${summary.allocatedServings} serv matched`}
              </div>
            </div>

            <div className="p-4 space-y-1">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-[#6B7280]">
                Thermal & Hub Status
              </div>
              <div className="font-mono text-xl font-bold text-[#154334] tabular-nums">
                {breakdown.criticalBatchesCount}{' '}
                <span className="text-xs font-normal text-[#6B7280]">urgent (&le;60m)</span>
              </div>
              <div className="text-[11px] font-mono text-[#52525B] tabular-nums">
                {breakdown.atHubBatchesCount} at Hub · {breakdown.safeBatchesCount} SAFE
              </div>
            </div>
          </div>

          <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EAE6DD]">
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
                  <Warehouse className="w-4.5 h-4.5 text-[#139A78]" />
                  <span>Pool Stock ({filteredPoolBatches.length})</span>
                </h3>
                <button
                  type="button"
                  onClick={() => setSubPage('planner')}
                  className="text-xs font-semibold text-[#139A78] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <RouteIcon className="w-3.5 h-3.5" />
                  <span>Open Route Planner →</span>
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-[#6B7280] absolute left-2.5 top-2.5" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter batch, donor, dish..."
                    aria-label="Filter pool stock"
                    className="min-h-[34px] pl-8 pr-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38] w-44 sm:w-52"
                  />
                </div>

                <div className="grid grid-cols-4 gap-1 p-1 bg-[#F3EFE6] rounded-lg">
                  {(
                    [
                      ['all', t.common.all],
                      ['veg', t.common.veg],
                      ['non-veg', t.common.nonVeg],
                      ['urgent', 'Urgent'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setDietFilter(key)}
                      className={`min-h-[28px] px-2.5 rounded-md text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                        dietFilter === key
                          ? 'bg-white text-[#154334] shadow-xs'
                          : 'text-[#52525B] hover:text-[#154334]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {filteredPoolBatches.length === 0 ? (
              <div className="py-10 text-center space-y-3">
                <p className="text-sm text-[#6B7280]">{t.areaPool.emptyLedgerTitle}</p>
                <button
                  type="button"
                  onClick={startHubPoolSimulation}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>Start Live Wave</span>
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#EAE6DD]">
                {filteredPoolBatches.map(({ batch, spoilage }) => {
                  const freeServ = Math.max(
                    0,
                    batch.confirmedServings - batch.allocatedServings,
                  );
                  const allocPct =
                    batch.confirmedServings > 0
                      ? Math.round((batch.allocatedServings / batch.confirmedServings) * 100)
                      : 0;

                  return (
                    <div
                      key={batch.id}
                      className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1 flex-1 basis-64">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-[#154334]">
                            {batch.id}
                          </span>
                          {batch.sourceKind && batch.sourceKind !== 'restaurant' && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FFF7ED] border border-[#FED7AA] text-[#C2410C] font-semibold text-[10px]">
                              {batch.sourceKind === 'marriage'
                                ? 'Marriage Hall'
                                : batch.sourceKind === 'hotel'
                                  ? 'Hotel'
                                  : 'Event'}
                            </span>
                          )}
                          <strong className="text-[#2A2F38]">
                            {batch.sourceEventName || batch.restaurantName}
                          </strong>
                          <span className="text-[#6B7280] truncate">— {batch.dishSummary}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 font-mono text-[#52525B] tabular-nums">
                          <span className="text-[#139A78] font-semibold">
                            {freeServ}/{batch.confirmedServings} {t.common.free}
                          </span>
                          <span className="w-20 h-1.5 rounded-full bg-[#F3EFE6] overflow-hidden inline-block">
                            <span
                              className="block h-full bg-[#139A78]"
                              style={{ width: `${allocPct}%` }}
                            />
                          </span>
                          <span>{localizeDiet(batch.diet, lang)}</span>
                          <span>·</span>
                          <span>{localizeStage(batch.stage, lang)}</span>
                          <span>·</span>
                          <span>{spoilage.tempC}°C</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 shrink-0">
                        <StatusIndicator status={spoilage.status} compact />
                        <span className="font-mono text-[#52525B] tabular-nums">
                          {spoilage.safeTimeLeftMinutes}m {t.common.safeLeft}
                        </span>
                        {freeServ > 0 && openRequests.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setOverrideBatchId(batch.id);
                              setSubPage('allocate');
                            }}
                            className="font-semibold text-[#154334] hover:underline cursor-pointer"
                          >
                            Allocate
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            openBatchTwin(batch.id);
                            onOpenTwin(batch.id);
                          }}
                          className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Box className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>{t.common.inspect3d}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: Multi-Stop Shelter Route Planner */}
      {subPage === 'planner' && (
        <ShelterRoutePlannerPanel
          areaId={state.activeAreaId}
          onOpenTwin={onOpenTwin}
          onOpenMap={onOpenMap}
          onDispatched={() => onOpenMap ? onOpenMap(true) : setSubPage('pool')}
        />
      )}

      {/* TAB 3: Direct Allocate & Open Requests with Live Rule Verification */}
      {subPage === 'allocate' && (
        <div className="space-y-4">
          <form
            onSubmit={handleDirectOverride}
            className="bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-5"
          >
            <div className="pb-4 border-b border-[#EAE6DD] flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
                  <ArrowRight className="w-4.5 h-4.5 text-[#139A78]" />
                  <span>{t.areaPool.directAllocTitle}</span>
                </h3>
                <p className="text-xs text-[#6B7280] mt-0.5">{t.areaPool.directAllocSub}</p>
              </div>
              {allocPreview && allocPreview.maxAssignableServings > 0 && (
                <button
                  type="button"
                  onClick={() => setOverrideServings(allocPreview.maxAssignableServings)}
                  className="text-xs font-semibold text-[#139A78] hover:underline cursor-pointer"
                >
                  Fill Exact Need ({allocPreview.maxAssignableServings} serv)
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <label
                  htmlFor="pool-source-batch"
                  className="block text-xs font-semibold text-[#52525B]"
                >
                  {t.areaPool.sourceBatch} ({unallocatedBatches.length} {t.common.free})
                </label>
                <select
                  id="pool-source-batch"
                  value={effectiveOverrideBatchId}
                  onChange={(e) => setOverrideBatchId(e.target.value)}
                  disabled={unallocatedBatches.length === 0}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38]"
                >
                  {unallocatedBatches.length === 0 ? (
                    <option value="">{t.areaPool.noFreeBatches}</option>
                  ) : (
                    unallocatedBatches.map(({ batch, spoilage }) => (
                      <option key={batch.id} value={batch.id}>
                        {batch.id} · {batch.sourceEventName || batch.restaurantName} (
                        {batch.confirmedServings - batch.allocatedServings} {t.common.free} ·{' '}
                        {localizeDiet(batch.diet, lang)} · {spoilage.safeTimeLeftMinutes}m)
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="pool-target-request"
                  className="block text-xs font-semibold text-[#52525B]"
                >
                  {t.areaPool.targetRequest} ({openRequests.length} {t.areaPool.openLabel})
                </label>
                <select
                  id="pool-target-request"
                  value={effectiveOverrideRequestId}
                  onChange={(e) => setOverrideRequestId(e.target.value)}
                  disabled={openRequests.length === 0}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38]"
                >
                  {openRequests.length === 0 ? (
                    <option value="">{t.areaPool.allRequestsMatched}</option>
                  ) : (
                    openRequests.map((req) => (
                      <option key={req.id} value={req.id}>
                        {req.centreName} ({t.common.needed}{' '}
                        {req.servingsNeeded - req.servingsAllocated} ·{' '}
                        {localizeDietNeed(req.dietNeed, lang)})
                      </option>
                    ))
                  )}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="pool-alloc-servings"
                  className="block text-xs font-semibold text-[#52525B]"
                >
                  {t.areaPool.servingsLabel}
                </label>
                <input
                  id="pool-alloc-servings"
                  type="number"
                  min={1}
                  max={600}
                  value={overrideServings}
                  onChange={(e) => setOverrideServings(Number(e.target.value))}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-sm tabular-nums text-[#2A2F38]"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="pool-alloc-note"
                  className="block text-xs font-semibold text-[#52525B]"
                >
                  {t.areaPool.dispatchNote}
                </label>
                <input
                  id="pool-alloc-note"
                  type="text"
                  value={overrideReason}
                  onChange={(e) => setOverrideReason(e.target.value)}
                  className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38]"
                />
              </div>
            </div>

            {/* Live Pre-Dispatch Rule & Thermal Compatibility Gate */}
            {allocPreview && (
              <div
                className={`rounded-lg border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                  allocPreview.hardCheck.allowed && allocPreview.scoreTotal !== null
                    ? 'bg-[#EFF7F4] border-[#C6E6DA] text-[#154334]'
                    : 'bg-[#FEF2F2] border-[#FCA5A5] text-[#991B1B]'
                }`}
              >
                <div className="flex items-center gap-2">
                  {allocPreview.hardCheck.allowed && allocPreview.scoreTotal !== null ? (
                    <CheckCircle2 className="w-4 h-4 text-[#139A78] shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-[#DC2626] shrink-0" />
                  )}
                  <span className="font-semibold">
                    {allocPreview.hardCheck.allowed && allocPreview.scoreTotal !== null
                      ? `Match Score ${allocPreview.scoreTotal}/100 · ${allocPreview.routeLabel}`
                      : allocPreview.hardCheck.reason ?? 'Incompatible pair'}
                  </span>
                </div>
                {allocPreview.hardCheck.allowed && (
                  <span className="font-mono tabular-nums">
                    {allocPreview.hardCheck.estimatedDistanceKm} km (~
                    {allocPreview.hardCheck.estimatedArrivalMinutes}m ETA) · Arrival danger{' '}
                    {allocPreview.hardCheck.projectedDangerAtArrival}m/240m
                  </span>
                )}
              </div>
            )}

            {overrideError && (
              <p className="text-xs font-medium text-[#B91C1C]">{overrideError}</p>
            )}

            <button
              type="submit"
              disabled={
                !effectiveOverrideBatchId ||
                !effectiveOverrideRequestId ||
                (allocPreview !== null && !allocPreview.hardCheck.allowed)
              }
              className="min-h-[42px] px-5 py-2 rounded-lg bg-[#154334] hover:bg-[#0E3125] disabled:bg-[#9CA3AF]/40 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
            >
              <span>{t.areaPool.allocateNow}</span>
            </button>
          </form>

          <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-3">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EAE6DD]">
              <h3 className="font-display text-base font-bold text-[#154334]">
                Open Centre Requests ({openRequests.length})
              </h3>
              <span className="text-xs font-mono text-[#139A78] font-semibold tabular-nums">
                {summary.openDemandServings} {t.common.needed}
              </span>
            </div>

            {openRequests.length === 0 ? (
              <p className="py-6 text-center text-sm text-[#6B7280]">
                {t.areaPool.allRequestsMatched}
              </p>
            ) : (
              <div className="divide-y divide-[#EAE6DD]">
                {openRequests.map((req) => {
                  const needed = Math.max(0, req.servingsNeeded - req.servingsAllocated);
                  const isSelected = req.id === effectiveOverrideRequestId;
                  return (
                    <div
                      key={req.id}
                      className={`py-3.5 px-2 rounded-lg flex flex-wrap items-center justify-between gap-3 text-xs ${
                        isSelected ? 'bg-[#FAF8F3]' : ''
                      }`}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#2A2F38]">{req.centreName}</span>
                          {req.urgency === 'high' && (
                            <span className="px-1.5 py-0.5 rounded bg-[#FEF2F2] text-[#B91C1C] font-semibold text-[10px]">
                              Priority
                            </span>
                          )}
                        </div>
                        <div className="text-[#52525B]">
                          {localizeCentreType(req.centreType, lang)} ·{' '}
                          {localizeDietNeed(req.dietNeed, lang)} · Needed by {req.neededByLabel}
                          {req.allergies.length > 0
                            ? ` · Excludes: ${req.allergies.join(', ')}`
                            : ''}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                        <span className="text-[#154334] font-semibold">
                          {needed} {t.common.needed} ({req.servingsAllocated}/{req.servingsNeeded})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setOverrideRequestId(req.id);
                            const avail = selectedBatchObj
                              ? Math.max(
                                  1,
                                  selectedBatchObj.confirmedServings -
                                    selectedBatchObj.allocatedServings,
                                )
                              : needed;
                            setOverrideServings(Math.min(needed, avail));
                          }}
                          className="font-sans font-semibold text-[#154334] hover:underline cursor-pointer"
                        >
                          {isSelected ? 'Selected' : 'Select'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
