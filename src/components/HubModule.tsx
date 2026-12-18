import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BellRing,
  Box,
  CheckCircle2,
  Flame,
  OctagonAlert,
  Receipt,
  ScanLine,
  ShieldCheck,
  Thermometer,
  Truck,
  Warehouse,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { BENGALURU_AREAS } from '../store/dataAccess';
import {
  TRANSLATIONS,
  localizeAreaName,
  localizeDiet,
  localizeStage,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { evaluateHubInspection } from '../lib/hubSafety';
import { StatusIndicator } from './StatusIndicator';
import { CustodyModal } from './CustodyModal';
import { BillQrModal } from './BillQrModal';
import { SubPageBar } from './SubPageBar';

interface HubModuleProps {
  onOpenTwin: (batchId: string) => void;
}

type HubSubPage = 'incoming' | 'qc' | 'pool';

function formatSourceKindLabel(kind?: 'restaurant' | 'hotel' | 'marriage' | 'event'): string {
  if (kind === 'marriage') return 'Marriage Hall';
  if (kind === 'hotel') return 'Hotel';
  if (kind === 'event') return 'Event';
  return 'Kitchen';
}

export const HubModule: React.FC<HubModuleProps> = ({ onOpenTwin }) => {
  const {
    state,
    referenceTimeMs,
    setActiveAreaId,
    openBatchTwin,
    hubReceiveBatch,
    hubReviewBatch,
    simulateIncomingHubEventDispatch,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const lang = state.language;

  const activeHub =
    state.hubs.find((h) => h.areaId === state.activeAreaId) ?? state.hubs[0];
  const activeAreaId = activeHub?.areaId ?? state.activeAreaId;

  const areaBatches = useMemo(
    () => state.batches.filter((b) => b.areaId === activeAreaId),
    [state.batches, activeAreaId],
  );

  // 0. Incoming Direct-to-Hub Notifications (from Hotels, Marriages, Events, Kitchens)
  const incomingAlerts = useMemo(() => {
    return areaBatches
      .filter((b) => {
        if (
          b.stage === 'At hub' ||
          b.stage === 'Delivered' ||
          b.stage === 'Expired' ||
          b.stage === 'Cancelled'
        ) {
          return false;
        }
        const hasHubJob = state.deliveries.some(
          (j) =>
            j.batchId === b.id &&
            j.status !== 'Cancelled' &&
            j.status !== 'Delivered' &&
            (j.requestId === 'HUB-DIRECT' ||
              j.stops.some((s) => s.kind === 'dropoff-hub')),
        );
        return (
          Boolean(b.directToHub) ||
          b.sourceKind === 'marriage' ||
          b.sourceKind === 'event' ||
          b.sourceKind === 'hotel' ||
          hasHubJob
        );
      })
      .map((batch) => {
        const sp = evaluateBatchSpoilage(batch, referenceTimeMs);
        const job = state.deliveries.find(
          (j) =>
            j.batchId === batch.id &&
            j.status !== 'Cancelled' &&
            j.status !== 'Delivered',
        );
        return { batch, spoilage: sp, job };
      })
      .filter(({ spoilage }) => spoilage.status !== 'DO_NOT_SERVE');
  }, [areaBatches, state.deliveries, referenceTimeMs]);

  // 1. Batches at Hub awaiting Safety Inspection Form
  const atHubBatches = useMemo(
    () => areaBatches.filter((b) => b.stage === 'At hub' && !b.hubRecheck),
    [areaBatches],
  );

  // 2. Verified Hub Stock (inspected & accepted at hub)
  const verifiedPoolBatches = useMemo(
    () =>
      areaBatches.filter(
        (b) => b.stage === 'At hub' && b.hubRecheck?.decision === 'accepted',
      ),
    [areaBatches],
  );

  const [subPage, setSubPage] = useState<HubSubPage>(() =>
    incomingAlerts.length > 0
      ? 'incoming'
      : atHubBatches.length > 0
        ? 'qc'
        : verifiedPoolBatches.length > 0
          ? 'pool'
          : 'qc',
  );

  const [tempInputs, setTempInputs] = useState<Record<string, number>>({});
  const [servingsInputs, setServingsInputs] = useState<Record<string, number>>({});
  const [reheatMap, setReheatMap] = useState<Record<string, boolean>>({});
  const [visualChecks, setVisualChecks] = useState<Record<string, boolean>>({});
  const [pkgChecks, setPkgChecks] = useState<Record<string, boolean>>({});
  const [notesInputs, setNotesInputs] = useState<Record<string, string>>({});
  const [custodyBatchId, setCustodyBatchId] = useState<string | null>(null);
  const [billTarget, setBillTarget] = useState<{ batchId: string; tab?: 'bill' | 'verify' } | null>(null);

  const navItems: {
    id: HubSubPage;
    label: string;
    count: number;
    accent?: 'green' | 'red' | 'amber';
    icon: React.ReactNode;
  }[] = [
    {
      id: 'incoming',
      label: 'Incoming Alerts',
      count: incomingAlerts.length,
      accent: incomingAlerts.length > 0 ? 'amber' : 'green',
      icon: <BellRing className="w-3.5 h-3.5" />,
    },
    {
      id: 'qc',
      label: 'Safety Inspection Form',
      count: atHubBatches.length,
      accent: atHubBatches.length > 0 ? 'red' : 'green',
      icon: <ShieldCheck className="w-3.5 h-3.5" />,
    },
    {
      id: 'pool',
      label: 'Verified Hub Stock',
      count: verifiedPoolBatches.length,
      accent: 'green',
      icon: <Warehouse className="w-3.5 h-3.5" />,
    },
  ];

  const totalFreeServings = verifiedPoolBatches.reduce(
    (acc, b) => acc + Math.max(0, b.confirmedServings - b.allocatedServings),
    0,
  );

  return (
    <div className="space-y-4">
      {/* Crisp Hub Header + 2-Tab Navigation */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="text-[11px] text-[#6B7280] truncate">
              {activeHub?.name} · {activeHub?.neighbourhood} · {state.requests.filter(r=>r.areaId===activeAreaId && r.status!=='Delivered').reduce((n,r)=>n+Math.max(0,r.servingsNeeded-r.servingsAllocated),0)} {t.common.servings} {t.common.needed}
            </div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38] leading-tight truncate">
              {t.hub.heading}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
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

            <button
              type="button"
              onClick={() => setBillTarget({ batchId: '__VERIFY__', tab: 'verify' })}
              className="min-h-[38px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <ScanLine className="w-3.5 h-3.5" />
              <span>{t.extras.verifyBillQrBtn}</span>
            </button>
          </div>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Hub desk sections"
        />
      </div>

      {/* TAB 0: Incoming Direct-to-Hub Alerts (Hotels, Marriages, Events) */}
      {subPage === 'incoming' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EAE6DD]">
            <div>
              <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
                <BellRing className="w-4.5 h-4.5 text-[#EA6C53]" />
                <span>Incoming Hub Alerts ({incomingAlerts.length})</span>
              </h3>
              <p className="text-xs text-[#6B7280] mt-0.5">
                Live direct-to-hub notices from Hotels, Marriage Halls & Events — check batches in when trays reach the Hub.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => simulateIncomingHubEventDispatch('hotel')}
                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:border-[#139A78] text-xs font-semibold text-[#154334] cursor-pointer whitespace-nowrap"
              >
                + Hotel Alert
              </button>
              <button
                type="button"
                onClick={() => simulateIncomingHubEventDispatch('marriage')}
                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:border-[#139A78] text-xs font-semibold text-[#154334] cursor-pointer whitespace-nowrap"
              >
                + Marriage Alert
              </button>
              <button
                type="button"
                onClick={() => simulateIncomingHubEventDispatch('event')}
                className="min-h-[32px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:border-[#139A78] text-xs font-semibold text-[#154334] cursor-pointer whitespace-nowrap"
              >
                + Event Alert
              </button>
            </div>
          </div>

          {incomingAlerts.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-sm text-[#6B7280]">
                No pending direct-to-hub alerts from Hotels, Marriages, or Events in this zone.
              </p>
              <p className="text-xs text-[#9CA3AF]">
                Use "+ Marriage Alert" above or submit from Restaurant / Events & Marriages desks to test live arrival.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#EAE6DD]">
              {incomingAlerts.map(({ batch, spoilage, job }) => {
                const sourceLabel = formatSourceKindLabel(batch.sourceKind);
                return (
                  <div
                    key={`inc-${batch.id}`}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-[#154334]">{batch.id}</span>
                        <span className="px-2 py-0.5 rounded bg-[#FFF7ED] border border-[#FED7AA] text-[#C2410C] font-semibold">
                          {sourceLabel}
                        </span>
                        <strong className="text-[#2A2F38]">
                          {batch.sourceEventName || batch.restaurantName}
                        </strong>
                        <span className="text-[#6B7280]">— {batch.dishSummary}</span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5 font-mono text-[#52525B] tabular-nums">
                        <span className="text-[#139A78] font-semibold">
                          {batch.confirmedServings} {t.common.servings} ({localizeDiet(batch.diet, lang)})
                        </span>
                        <span>·</span>
                        <span>{localizeStage(batch.stage, lang)}</span>
                        <span>·</span>
                        <span>{spoilage.tempC}°C</span>
                        {job && (
                          <>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 text-[#154334]">
                              <Truck className="w-3 h-3" />
                              {job.driverName} (~{job.estimatedMinutes}m)
                            </span>
                          </>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                      <StatusIndicator status={spoilage.status} compact />
                      <span className="font-mono text-[#52525B] tabular-nums">
                        {spoilage.safeTimeLeftMinutes}m {t.common.safeLeft}
                      </span>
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
                      <button
                        type="button"
                        onClick={() => {
                          hubReceiveBatch(batch.id);
                          setSubPage('qc');
                        }}
                        className="min-h-[34px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                      >
                        Check In at Hub →
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 1: Safety Inspection Form */}
      {subPage === 'qc' && (
        <div className="space-y-4">
          {incomingAlerts.length > 0 && (
            <div className="rounded-xl bg-[#FFFBEB] border border-[#F59E0B]/40 p-4 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs">
                <BellRing className="w-4.5 h-4.5 text-[#D97706] shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold text-[#92400E]">
                    {incomingAlerts.length} Incoming Hub Dispatch{incomingAlerts.length > 1 ? 'es' : ''} from Hotels / Marriages / Events
                  </div>
                  <div className="text-[#78350F] mt-0.5">
                    {incomingAlerts[0].batch.sourceEventName || incomingAlerts[0].batch.restaurantName} ({incomingAlerts[0].batch.confirmedServings} {t.common.servings}) is en route to {activeHub?.name}.
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => hubReceiveBatch(incomingAlerts[0].batch.id)}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  Check In {incomingAlerts[0].batch.id} →
                </button>
                <button
                  type="button"
                  onClick={() => setSubPage('incoming')}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-[#F59E0B]/40 bg-white text-[#92400E] text-xs font-semibold cursor-pointer whitespace-nowrap"
                >
                  View All Alerts ({incomingAlerts.length})
                </button>
              </div>
            </div>
          )}

          {atHubBatches.length === 0 ? (
            <div className="bg-white border border-[#EAE6DD] rounded-xl p-10 text-center space-y-3">
              <p className="text-sm font-medium text-[#4C5D54]">{t.hub.emptyQueue}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {incomingAlerts.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSubPage('incoming')}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-semibold cursor-pointer"
                  >
                    Open Incoming Alerts ({incomingAlerts.length})
                  </button>
                )}
                {verifiedPoolBatches.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSubPage('pool')}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
                  >
                    View Verified Hub Stock ({verifiedPoolBatches.length})
                  </button>
                )}
              </div>
            </div>
          ) : (
            atHubBatches.map((batch) => {
              const sp = evaluateBatchSpoilage(batch, referenceTimeMs);
              const measuredTemp = tempInputs[batch.id] ?? sp.tempC;
              const maxServings = batch.confirmedServings || batch.expectedServings;
              const verifiedServings = servingsInputs[batch.id] ?? maxServings;
              const isReheated = reheatMap[batch.id] ?? false;
              const visualOk = visualChecks[batch.id] ?? true;
              const pkgOk = pkgChecks[batch.id] ?? true;
              const note = notesInputs[batch.id] ?? '';

              const linkedJob = state.deliveries.find(
                (j) =>
                  j.batchId === batch.id &&
                  j.status === 'At Hub' &&
                  j.stops.some((s) => s.kind === 'dropoff-centre'),
              );
              const routeEtaMin = linkedJob?.estimatedMinutes ?? 15;

              const inspection = evaluateHubInspection({
                measuredTempC: measuredTemp,
                startTempC: batch.startTempC,
                spoilageStatus: sp.status,
                safeTimeLeftMinutes: sp.safeTimeLeftMinutes,
                dangerMinutes: sp.dangerMinutes,
                routeEtaMinutes: routeEtaMin,
                visualOk,
                packagingOk: pkgOk,
                verifiedServings,
              });

              return (
                <div
                  key={batch.id}
                  className="bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-5"
                >
                  {/* Clean Batch Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280]">
                        <span className="font-mono font-bold text-[#154334]">{batch.id}</span>
                        {batch.sourceKind && batch.sourceKind !== 'restaurant' && (
                          <span className="px-1.5 py-0.5 rounded bg-[#FFF7ED] border border-[#FED7AA] text-[#C2410C] font-semibold">
                            {formatSourceKindLabel(batch.sourceKind)}
                          </span>
                        )}
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          {maxServings} {t.common.servings} ({localizeDiet(batch.diet, lang)})
                        </span>
                        {linkedJob && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {t.hub.destination}:{' '}
                              <strong className="text-[#154334]">{linkedJob.centreName}</strong>
                            </span>
                          </>
                        )}
                      </div>
                      <h3 className="font-display text-base sm:text-lg font-bold text-[#2A2F38]">
                        {batch.sourceEventName || batch.restaurantName} — {batch.dishSummary}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#52525B] tabular-nums">
                        <StatusIndicator status={sp.status} compact />
                        <span aria-hidden="true">·</span>
                        <span>
                          {t.common.safeLeft}:{' '}
                          <strong className="font-mono text-[#154334]">
                            {sp.safeTimeLeftMinutes}m
                          </strong>
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t.common.dangerClock}:{' '}
                          <strong className="font-mono">{sp.dangerMinutes}m</strong>
                        </span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          openBatchTwin(batch.id);
                          onOpenTwin(batch.id);
                        }}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Box className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.common.inspect3d}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setBillTarget({ batchId: batch.id, tab: 'bill' })}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <Receipt className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.extras.billQrBtn}</span>
                      </button>
                    </div>
                  </div>

                  {/* Streamlined Safety Inspection Form */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {/* Probe Temperature */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`hub-temp-${batch.id}`}
                          className="text-xs font-semibold text-[#52525B]"
                        >
                          {t.hub.probeTemp}
                        </label>
                        <span
                          className={`text-xs font-semibold ${
                            inspection.thermalZone === 'hot'
                              ? 'text-[#139A78]'
                              : inspection.thermalZone === 'chilled'
                                ? 'text-[#1D4ED8]'
                                : 'text-[#B45309]'
                          }`}
                        >
                          {inspection.thermalZone === 'hot'
                            ? 'Hot ≥60°C'
                            : inspection.thermalZone === 'chilled'
                              ? 'Chilled ≤5°C'
                              : '5–60°C Caution'}
                        </span>
                      </div>
                      <div className="relative">
                        <Thermometer className="w-4 h-4 text-[#52525B] absolute left-3 top-3" />
                        <input
                          id={`hub-temp-${batch.id}`}
                          type="number"
                          step="0.5"
                          value={measuredTemp}
                          onChange={(e) =>
                            setTempInputs((prev) => ({
                              ...prev,
                              [batch.id]: Number(e.target.value),
                            }))
                          }
                          className="w-full min-h-[42px] pl-9 pr-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-sm tabular-nums text-[#2A2F38]"
                        />
                      </div>
                    </div>

                    {/* Usable Servings Verified */}
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <label
                          htmlFor={`hub-servings-${batch.id}`}
                          className="text-xs font-semibold text-[#52525B]"
                        >
                          Usable Servings Verified
                        </label>
                        <span className="text-xs font-mono text-[#6B7280] tabular-nums">
                          Declared {maxServings}
                        </span>
                      </div>
                      <input
                        id={`hub-servings-${batch.id}`}
                        type="number"
                        min={1}
                        max={maxServings}
                        value={verifiedServings}
                        onChange={(e) =>
                          setServingsInputs((prev) => ({
                            ...prev,
                            [batch.id]: Math.max(
                              1,
                              Math.min(maxServings, Number(e.target.value) || 1),
                            ),
                          }))
                        }
                        className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-sm tabular-nums text-[#2A2F38]"
                      />
                    </div>

                    {/* Look & Aroma */}
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[#52525B]">
                        {t.hub.lookAroma}
                      </div>
                      <div className="grid grid-cols-2 gap-1 p-1 bg-[#F3EFE6] rounded-lg">
                        <button
                          type="button"
                          onClick={() => setVisualChecks((p) => ({ ...p, [batch.id]: true }))}
                          className={`min-h-[36px] rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                            visualOk ? 'bg-white text-[#154334] shadow-xs' : 'text-[#52525B]'
                          }`}
                        >
                          {t.hub.fresh}
                        </button>
                        <button
                          type="button"
                          onClick={() => setVisualChecks((p) => ({ ...p, [batch.id]: false }))}
                          className={`min-h-[36px] rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                            !visualOk ? 'bg-[#B91C1C] text-white' : 'text-[#52525B]'
                          }`}
                        >
                          {t.hub.concern}
                        </button>
                      </div>
                    </div>

                    {/* Packaging Seal */}
                    <div className="space-y-1.5">
                      <div className="text-xs font-semibold text-[#52525B]">
                        {t.hub.packagingSeal}
                      </div>
                      <div className="grid grid-cols-2 gap-1 p-1 bg-[#F3EFE6] rounded-lg">
                        <button
                          type="button"
                          onClick={() => setPkgChecks((p) => ({ ...p, [batch.id]: true }))}
                          className={`min-h-[36px] rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                            pkgOk ? 'bg-white text-[#154334] shadow-xs' : 'text-[#52525B]'
                          }`}
                        >
                          {t.hub.intact}
                        </button>
                        <button
                          type="button"
                          onClick={() => setPkgChecks((p) => ({ ...p, [batch.id]: false }))}
                          className={`min-h-[36px] rounded-md text-xs font-semibold cursor-pointer transition-colors ${
                            !pkgOk ? 'bg-[#B91C1C] text-white' : 'text-[#52525B]'
                          }`}
                        >
                          {t.hub.damaged}
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Conditional Reheat Recovery Action */}
                  {inspection.thermalZone === 'danger' && sp.status !== 'DO_NOT_SERVE' && (
                    <div className="rounded-lg bg-[#FEF9EC] border border-[#F0D99C] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs text-[#78350F]">
                        <strong className="font-semibold">Below 60°C on arrival:</strong> Reheat to 78°C+ before sealing dispatch.
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setTempInputs((p) => ({ ...p, [batch.id]: 78 }));
                          setReheatMap((p) => ({ ...p, [batch.id]: true }));
                          setNotesInputs((p) => ({
                            ...p,
                            [batch.id]: 'Reheated to 78°C & re-sealed hot-box at hub.',
                          }));
                        }}
                        className="min-h-[34px] px-3 py-1 rounded-md bg-[#E68A12] hover:bg-[#C86D0B] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <Flame className="w-3.5 h-3.5" />
                        <span>Log Reheat 78°C</span>
                      </button>
                    </div>
                  )}

                  {/* Inspector Notes */}
                  <div className="space-y-1.5">
                    <label
                      htmlFor={`hub-notes-${batch.id}`}
                      className="block text-xs font-semibold text-[#52525B]"
                    >
                      {t.hub.inspectorNotes}
                    </label>
                    <input
                      id={`hub-notes-${batch.id}`}
                      type="text"
                      placeholder="Enter temperature or seal inspection notes..."
                      value={note}
                      onChange={(e) =>
                        setNotesInputs((prev) => ({
                          ...prev,
                          [batch.id]: e.target.value,
                        }))
                      }
                      className="w-full min-h-[42px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs sm:text-sm text-[#2A2F38]"
                    />
                  </div>

                  {inspection.blockReason && (
                    <div className="rounded-lg bg-[#FEF2F2] border border-[#FCA5A5] px-3.5 py-2.5 flex items-center gap-2 text-xs text-[#991B1B] font-medium">
                      <AlertTriangle className="w-4 h-4 shrink-0 text-[#DC2626]" />
                      <span>{inspection.blockReason}</span>
                    </div>
                  )}

                  {/* Accept / Reject Actions */}
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <button
                      type="button"
                      disabled={!inspection.canApprove}
                      onClick={() =>
                        hubReviewBatch({
                          batchId: batch.id,
                          measuredTempC: measuredTemp,
                          visualOk,
                          packagingOk: pkgOk,
                          decision: 'accepted',
                          notes: note || 'Cleared hub safety recheck.',
                          verifiedServings,
                          reheatedAtHub: isReheated,
                        })
                      }
                      className="min-h-[44px] px-5 py-2.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] disabled:bg-[#9CA3AF]/40 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>
                        {linkedJob ? t.hub.acceptDispatch : t.hub.acceptToPool}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        hubReviewBatch({
                          batchId: batch.id,
                          measuredTempC: measuredTemp,
                          visualOk,
                          packagingOk: pkgOk,
                          decision: 'rejected',
                          notes: note || 'Rejected at Hub safety inspection.',
                          verifiedServings,
                        })
                      }
                      className="min-h-[44px] px-4 py-2.5 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#B91C1C] text-sm font-semibold inline-flex items-center gap-2 transition-colors cursor-pointer"
                    >
                      <OctagonAlert className="w-4 h-4" />
                      <span>{t.hub.rejectSpoiled}</span>
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 2: Verified Hub Stock */}
      {subPage === 'pool' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
              <Warehouse className="w-4.5 h-4.5 text-[#139A78]" />
              <span>
                Verified Hub Stock ({verifiedPoolBatches.length})
              </span>
            </h3>
            <span className="text-xs font-mono text-[#139A78] font-semibold tabular-nums">
              {totalFreeServings} {t.common.free}
            </span>
          </div>

          {verifiedPoolBatches.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[#6B7280]">
                No verified batches in Hub Stock yet. Complete the Safety Inspection Form for arrived batches first.
              </p>
              {atHubBatches.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSubPage('qc')}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
                >
                  Open Safety Inspection Form ({atHubBatches.length})
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-[#EAE6DD]">
              {verifiedPoolBatches.map((b) => {
                const sp = evaluateBatchSpoilage(b, referenceTimeMs);
                const freeServings = Math.max(0, b.confirmedServings - b.allocatedServings);
                return (
                  <div
                    key={`pool-${b.id}`}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div>
                        <span className="font-mono font-bold text-[#154334]">{b.id}</span> ·{' '}
                        <strong className="text-[#2A2F38]">{b.restaurantName}</strong> — {b.dishSummary}
                      </div>
                      <div className="font-mono text-[#139A78] font-semibold tabular-nums">
                        {freeServings}/{b.confirmedServings} {t.common.free} · {b.hubRecheck?.measuredTempC ?? sp.tempC}°C
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 shrink-0">
                      <StatusIndicator status={sp.status} compact />
                      <span className="font-mono text-[#52525B] tabular-nums">
                        {sp.safeTimeLeftMinutes}m {t.common.safeLeft}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          openBatchTwin(b.id);
                          onOpenTwin(b.id);
                        }}
                        className="font-semibold text-[#154334] hover:underline cursor-pointer"
                      >
                        {t.common.inspect3d}
                      </button>
                      <button
                        type="button"
                        onClick={() => setBillTarget({ batchId: b.id, tab: 'bill' })}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Receipt className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.extras.billQrBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustodyBatchId(b.id)}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.extras.custodyAudit}</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      <CustodyModal
        batchId={custodyBatchId}
        actorRole="hub"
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
