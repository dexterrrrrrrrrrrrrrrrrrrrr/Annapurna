import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  HeartHandshake,
  MapPin,
  MessageSquare,
  Receipt,
  Send,
  Settings2,
  ShieldCheck,
  Truck,
  UserCheck,
} from 'lucide-react';
import type { CentreDietNeed } from '../types';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import {
  TRANSLATIONS,
  localizeAllergen,
  localizeCentreType,
  localizeDiet,
  localizeDietNeed,
  localizeJobStatus,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { estimateRoadTravel } from '../lib/matchingEngine';
import { answerDeliveryQuestion } from '../lib/deliveryAssistant';
import { StatusIndicator } from './StatusIndicator';
import { CustodyModal } from './CustodyModal';
import { BillQrModal } from './BillQrModal';
import { SubPageBar } from './SubPageBar';

interface CentresModuleProps {
  onOpenTwin?: (batchId: string) => void;
}

type CentreSubPage = 'request' | 'nearby' | 'deliveries' | 'assistant' | 'facility';

const ALLERGIES = ['Peanuts', 'Nuts', 'Dairy', 'Gluten', 'Soy', 'Shellfish'];

export const CentresModule: React.FC<CentresModuleProps> = () => {
  const {
    state,
    referenceTimeMs,
    submitCentreRequest,
    confirmCentreReceipt,
    updateCentreProfile,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];

  const areaCentres = useMemo(
    () => state.centres.filter((c) => c.areaId === state.activeAreaId),
    [state.centres, state.activeAreaId],
  );

  const [selectedCentreId, setSelectedCentreId] = useState<string>(
    areaCentres[0]?.id ?? 'C-01',
  );
  const activeCentre =
    areaCentres.find((c) => c.id === selectedCentreId) ?? areaCentres[0];

  const [subPage, setSubPage] = useState<CentreSubPage>('request');

  // Request Form State
  const [servingsNeeded, setServingsNeeded] = useState<number>(40);
  const [dietNeed, setDietNeed] = useState<CentreDietNeed>(
    activeCentre?.dietPreference ?? 'veg',
  );
  const [allergies, setAllergies] = useState<string[]>(
    activeCentre?.excludedAllergens ?? [],
  );
  const [neededByMinutes, setNeededByMinutes] = useState<number>(50);
  const [volunteerName, setVolunteerName] = useState<string>(
    activeCentre?.defaultVolunteerName ?? 'Volunteer Arun K.',
  );

  // Receipt Confirmation inline form state
  const [receiptServings, setReceiptServings] = useState<Record<string, number>>({});
  const [receiptIssues, setReceiptIssues] = useState<Record<string, string>>({});

  // Custody Modal + Delivery Assistant state
  const [assistantJobId, setAssistantJobId] = useState<string>('');
  const [assistantReply, setAssistantReply] = useState<ReturnType<typeof answerDeliveryQuestion> | null>(null);
  const [custodyModal, setCustodyModal] = useState<{ batchId: string; jobId: string } | null>(null);
  const [billModal, setBillModal] = useState<{ batchId: string; jobId: string } | null>(null);

  const handleSelectCentre = (id: string) => {
    setSelectedCentreId(id);
    setAssistantReply(null);
    const c = state.centres.find((item) => item.id === id);
    if (c) {
      setDietNeed(c.dietPreference);
      setAllergies(c.excludedAllergens);
      setServingsNeeded(Math.min(55, c.capacity));
      if (c.defaultVolunteerName) setVolunteerName(c.defaultVolunteerName);
    }
  };

  // Nearby available confirmed food batches (auto-excluding expired/red!)
  const nearbyFood = useMemo(() => {
    if (!activeCentre) return [];
    return state.batches
      .filter(
        (b) =>
          b.areaId === state.activeAreaId &&
          (b.stage === 'Confirmed' || b.stage === 'Matched' || b.stage === 'At hub') &&
          b.confirmedServings - b.allocatedServings > 0,
      )
      .map((batch) => {
        const rest = state.restaurants.find((r) => r.id === batch.restaurantId);
        const spoilage = evaluateBatchSpoilage(batch, referenceTimeMs);
        const travel = rest
          ? estimateRoadTravel(rest.location, activeCentre.location)
          : { distanceKm: 1.8, minutes: 8 };
        return { batch, spoilage, travel };
      })
      .filter(({ spoilage }) => spoilage.status !== 'DO_NOT_SERVE')
      .sort((a, b) => a.travel.distanceKm - b.travel.distanceKm);
  }, [state.batches, state.restaurants, state.activeAreaId, activeCentre, referenceTimeMs]);

  // Active deliveries & requests for selected centre
  const centreDeliveries = useMemo(() => {
    if (!activeCentre) return [];
    return state.deliveries.flatMap(j=>{
      if (j.status==='Cancelled') return [];
      const drops=j.stops.filter(s=>s.kind==='dropoff-centre' && s.targetId===activeCentre.id);
      if (!drops.length) return [];
      const target=drops.find(s=>!s.completed)??drops[0];
      return [{...j,centreId:activeCentre.id,centreName:activeCentre.name,batchId:target.batchId,
        requestId:target.requestId??j.requestId,servings:drops.reduce((n,s)=>n+(s.servings??j.servings),0),
        status:drops.every(s=>s.completed)?'Delivered' as const:j.status}];
    });
  }, [state.deliveries, activeCentre]);

  const centreRequests = useMemo(() => {
    if (!activeCentre) return [];
    return state.requests.filter((r) => r.centreId === activeCentre.id);
  }, [state.requests, activeCentre]);

  const toggleAllergy = (a: string) => {
    setAllergies((prev) =>
      prev.includes(a) ? prev.filter((item) => item !== a) : [...prev, a],
    );
  };

  const handleRequestSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCentre) return;
    const targetTime = new Date(referenceTimeMs + neededByMinutes * 60000);
    const label = `By ${targetTime.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
    submitCentreRequest({
      centreId: activeCentre.id,
      servingsNeeded: Math.max(5, servingsNeeded),
      dietNeed,
      allergies,
      neededByMinutes,
      neededByLabel: label,
      volunteerName: !activeCentre.hasPhoneUser ? volunteerName : undefined,
    });
    setSubPage('deliveries');
  };

  const navItems: {
    id: CentreSubPage;
    label: string;
    count?: number;
    accent?: 'green' | 'amber' | 'neutral';
    icon: React.ReactNode;
  }[] = [
    {
      id: 'request',
      label: 'Request Meals Form',
      icon: <HeartHandshake className="w-3.5 h-3.5" />,
    },
    {
      id: 'nearby',
      label: 'Nearby Surplus',
      count: nearbyFood.length,
      accent: 'green',
      icon: <MapPin className="w-3.5 h-3.5" />,
    },
    {
      id: 'deliveries',
      label: 'Incoming & Receipts',
      count: centreDeliveries.length,
      accent: 'amber',
      icon: <Truck className="w-3.5 h-3.5" />,
    },
    {
      id: 'assistant',
      label: 'Delivery GPS Assistant',
      icon: <MessageSquare className="w-3.5 h-3.5" />,
    },
    {
      id: 'facility',
      label: 'Facility Settings',
      icon: <Settings2 className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Crisp Community Header + Sub-Page Bar */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5">
          <div className="space-y-0.5 min-w-0">
            <div className="text-[11px] font-medium text-[#139A78]">
              {activeCentre?.type === 'temple'
                ? `${localizeCentreType('temple', state.language)} · ${t.common.volunteerAssisted}`
                : `${activeCentre?.neighbourhood} · ${t.centre.openUntil} ${activeCentre?.openUntil}`}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38] truncate">
                {activeCentre?.name}
              </h2>
              {activeCentre && !activeCentre.hasPhoneUser && (
                <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#E68A12]">
                  <UserCheck className="w-3.5 h-3.5" />
                  <span>{t.common.volunteerAssisted}</span>
                </span>
              )}
            </div>
          </div>

          <select
            value={activeCentre?.id ?? ''}
            onChange={(e) => handleSelectCentre(e.target.value)}
            aria-label="Select Centre or Temple Serving Point"
            className="w-full md:w-auto min-h-[40px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-white text-xs md:text-sm font-semibold text-[#154334]"
          >
            {areaCentres.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({localizeCentreType(c.type, state.language)})
              </option>
            ))}
          </select>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Community centre workflow pages"
        />
      </div>

      {/* SUB-PAGE 1: Focused Meal Request Form */}
      {subPage === 'request' && (
        <form
          onSubmit={handleRequestSubmit}
          className="w-full bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-4"
        >
          <div className="pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-lg font-bold text-[#2A2F38] inline-flex items-center gap-2">
              <HeartHandshake className="w-5 h-5 text-[#EA6C53]" />
              <span>{t.centre.requestForm}</span>
            </h3>
            <p className="text-xs text-[#52525B] mt-1">
              {t.centre.requestSub} · {activeCentre?.name}
            </p>
          </div>

          {activeCentre && !activeCentre.hasPhoneUser && (
            <div className="rounded-lg bg-[#FEF9EC] border border-[#F0D99C] p-3.5 space-y-2">
              <div className="text-xs font-semibold text-[#8E5B05]">
                {t.centre.templePointBanner}
              </div>
              <p className="text-xs text-[#6B4A08]">{t.centre.templePointDesc}</p>
              <input
                type="text"
                required
                value={volunteerName}
                onChange={(e) => setVolunteerName(e.target.value)}
                className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-white text-sm"
              />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                {t.centre.peopleCount}
              </label>
              <input
                type="number"
                min={5}
                max={250}
                required
                value={servingsNeeded}
                onChange={(e) => setServingsNeeded(Number(e.target.value))}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                {t.centre.neededWithin}
              </label>
              <select
                value={neededByMinutes}
                onChange={(e) => setNeededByMinutes(Number(e.target.value))}
                className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm"
              >
                <option value={30}>30 {t.common.minutes}</option>
                <option value={50}>50 {t.common.minutes}</option>
                <option value={75}>75 {t.common.minutes}</option>
                <option value={120}>120 {t.common.minutes}</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
              {t.centre.dietRequirements}
            </label>
            <select
              value={dietNeed}
              onChange={(e) => setDietNeed(e.target.value as CentreDietNeed)}
              className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm"
            >
              <option value="veg">{localizeDietNeed('veg', state.language)}</option>
              <option value="soft-veg">{localizeDietNeed('soft-veg', state.language)}</option>
              <option value="jain">{localizeDietNeed('jain', state.language)}</option>
              <option value="non-veg-ok">{localizeDietNeed('non-veg-ok', state.language)}</option>
            </select>
          </div>

          <div>
            <div className="text-xs font-semibold text-[#52525B] mb-1.5">
              {t.centre.allergiesExclude}
            </div>
            <div className="flex flex-wrap gap-2">
              {ALLERGIES.map((a) => {
                const selected = allergies.includes(a);
                return (
                  <button
                    key={a}
                    type="button"
                    onClick={() => toggleAllergy(a)}
                    className={`min-h-[38px] px-3 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#B91C1C] text-white border-[#B91C1C]'
                        : 'bg-[#FAF8F3] text-[#52525B] border-[#EAE6DD]'
                    }`}
                  >
                    ✕ {localizeAllergen(a, state.language)}
                  </button>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            className="w-full min-h-[48px] px-4 py-3 rounded-xl bg-[#EA6C53] hover:bg-[#D85840] text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
          >
            <Send className="w-4 h-4" />
            <span>{t.centre.submitRequest}</span>
          </button>
        </form>
      )}

      {/* SUB-PAGE 2: Food Available Nearby */}
      {subPage === 'nearby' && (
        <div className="editorial-card p-5 space-y-3">
          <div className="flex items-center justify-between pb-2 border-b border-[#EAE6DD]">
            <div>
              <h3 className="font-display text-base font-bold text-[#2A2F38]">
                {t.centre.nearbyFood}
              </h3>
              <p className="text-xs text-[#52525B]">
                {t.centre.nearbySub} {activeCentre?.name}
              </p>
            </div>
            <span className="font-mono text-xs text-[#139A78] font-semibold tabular-nums">
              {nearbyFood.length} {t.centre.safeBatchesCount}
            </span>
          </div>

          {nearbyFood.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[#6B7280]">{t.centre.noNearbyMsg}</p>
              <button
                type="button"
                onClick={() => setSubPage('request')}
                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-semibold cursor-pointer"
              >
                Submit a Meal Request →
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#EAE6DD]">
              {nearbyFood.map(({ batch, spoilage, travel }) => {
                const avail = batch.confirmedServings - batch.allocatedServings;
                return (
                  <div
                    key={batch.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280]">
                        <span className="font-mono font-semibold text-[#154334]">{batch.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{localizeDiet(batch.diet, state.language)}</span>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 tabular-nums">
                          <MapPin className="w-3 h-3 text-[#139A78]" />
                          {travel.distanceKm} km (~{travel.minutes}m)
                        </span>
                      </div>
                      <h4 className="font-semibold text-sm text-[#2A2F38]">
                        {batch.restaurantName} — {batch.dishSummary}
                      </h4>
                      <div className="flex flex-wrap items-center gap-3 text-xs tabular-nums">
                        <strong className="font-mono text-[#154334]">
                          {avail} {t.centre.availableServings}
                        </strong>
                        <span aria-hidden="true">·</span>
                        <StatusIndicator status={spoilage.status} compact />
                        <span aria-hidden="true">·</span>
                        <span className="text-[#52525B]">
                          {t.common.safeLeft} {spoilage.safeTimeLeftMinutes}m
                        </span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setServingsNeeded(Math.min(250, Math.max(5, avail)));
                        setSubPage('request');
                      }}
                      className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold shrink-0 cursor-pointer"
                    >
                      Request This Batch →
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-PAGE 3: Incoming Deliveries & Confirmation Receipts */}
      {subPage === 'deliveries' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
            <div>
              <h3 className="font-display text-lg font-bold text-[#2A2F38]">
                {t.centre.liveDeliveriesTitle}
              </h3>
              <p className="text-xs text-[#52525B]">
                {activeCentre?.name} · {t.centre.liveDeliveriesSub}
              </p>
            </div>
            <span className="font-mono text-xs text-[#6B7280] tabular-nums">
              {centreRequests.length} req · {centreDeliveries.length} trips
            </span>
          </div>

          {centreDeliveries.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[#6B7280]">{t.centre.noDeliveriesMsg}</p>
              <button
                type="button"
                onClick={() => setSubPage('request')}
                className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-semibold cursor-pointer"
              >
                Create Meal Request →
              </button>
            </div>
          ) : (
            <div className="space-y-3.5">
              {centreDeliveries.map((job) => {
                const activeDrop = job.stops.find(s=>!s.completed);
                const canReceive=job.status==='Out for Delivery' && activeDrop?.kind==='dropoff-centre' && activeDrop.targetId===activeCentre?.id;
                const recvVal = receiptServings[job.id] ?? (canReceive ? activeDrop?.servings ?? job.servings : job.servings);
                const issueVal = receiptIssues[job.id] ?? '';
                return (
                  <div
                    key={job.id}
                    className="p-4 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] space-y-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-mono text-[#6B7280]">
                          {job.id} · {job.batchId} · {job.routeMode === 'direct' ? t.areaPool.directPriority : t.areaPool.viaHubRecheck}
                        </div>
                        <h4 className="font-display font-semibold text-base text-[#2A2F38]">
                          {job.servings} {t.common.servings} · {job.restaurantName}
                        </h4>
                        <div className="text-xs text-[#52525B] inline-flex items-center gap-2 mt-0.5">
                          <Truck className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>
                            <strong>{job.driverName}</strong> ({job.driverPartnerType}) · {t.common.status}:{' '}
                            <strong className="text-[#154334]">
                              {localizeJobStatus(job.status, state.language)}
                            </strong>
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setBillModal({ batchId: job.batchId, jobId: job.id })}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          <span>{t.extras.billQrBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCustodyModal({ batchId: job.batchId, jobId: job.id })}
                          className="min-h-[34px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-xs font-semibold text-[#154334] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>{t.extras.custodyAudit}</span>
                        </button>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <div className="w-full h-2 bg-[#EAE6DD] rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#139A78] transition-all duration-300"
                          style={{ width: `${Math.round(job.progress * 100)}%` }}
                        />
                      </div>
                      <div className="flex justify-between text-[11px] text-[#6B7280] font-mono tabular-nums">
                        <span>{localizeJobStatus('Accepted', state.language)}</span>
                        <span>{localizeJobStatus('Picked Up', state.language)}</span>
                        <span>
                          {job.routeMode === 'via-hub'
                            ? localizeJobStatus('At Hub', state.language)
                            : t.areaPool.directPriority}
                        </span>
                        <span>{localizeJobStatus('Delivered', state.language)}</span>
                      </div>
                    </div>

                    {job.status !== 'Delivered' ? (
                      <div className="pt-2 border-t border-[#EAE6DD] grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
                        <div className="sm:col-span-3">
                          <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                            {t.centre.servingsReceived}
                          </label>
                          <input
                            type="number"
                            min={0}
                            max={canReceive ? activeDrop?.servings ?? job.servings : job.servings}
                            value={recvVal}
                            onChange={(e) =>
                              setReceiptServings((prev) => ({
                                ...prev,
                                [job.id]: Number(e.target.value),
                              }))
                            }
                            className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-white text-sm font-mono tabular-nums"
                          />
                        </div>
                        <div className="sm:col-span-5">
                          <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                            {t.centre.issueOptional}
                          </label>
                          <input
                            type="text"
                            value={issueVal}
                            onChange={(e) =>
                              setReceiptIssues((prev) => ({
                                ...prev,
                                [job.id]: e.target.value,
                              }))
                            }
                            className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-white text-xs"
                          />
                        </div>
                        <div className="sm:col-span-4">
                          <button
                            type="button"
                            disabled={!canReceive}
                            onClick={() =>
                              confirmCentreReceipt({
                                requestId: job.requestId,
                                jobId: job.id,
                                servingsReceived: recvVal,
                                issueReport: issueVal,
                              })
                            }
                            className="w-full min-h-[40px] px-3 py-2 rounded-lg bg-[#139A78] hover:bg-[#0F8265] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                          >
                            <CheckCircle2 className="w-4 h-4" />
                            <span>{t.centre.confirmReceipt}</span>
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="text-xs font-semibold text-[#139A78] inline-flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{t.centre.receiptConfirmedMsg}</span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* SUB-PAGE 4: Delivery GPS Assistant */}
      {subPage === 'assistant' && (
        <div className="w-full editorial-card p-5 sm:p-6 space-y-4">
          <div className="pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-lg font-bold text-[#2A2F38] inline-flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-[#139A78]" />
              <span>{t.extras.assistantTitle}</span>
            </h3>
            <p className="text-xs text-[#52525B] mt-1">
              Check live driver coordinates, ETA, and open map route for incoming deliveries to {activeCentre?.name}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {centreDeliveries.length > 0 ? (
              <select
                value={assistantJobId || centreDeliveries[0]?.id || ''}
                onChange={(e) => setAssistantJobId(e.target.value)}
                className="flex-1 min-h-[42px] px-3 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono"
              >
                {centreDeliveries.map((j) => (
                  <option key={j.id} value={j.id}>
                    {j.id} · {j.batchId} ({localizeJobStatus(j.status, state.language)})
                  </option>
                ))}
              </select>
            ) : (
              <div className="text-xs text-[#6B7280] flex-1">
                No active deliveries assigned right now.
              </div>
            )}

            <button
              type="button"
              onClick={() =>
                setAssistantReply(
                  answerDeliveryQuestion({
                    centreJobs: centreDeliveries,
                    drivers: state.drivers,
                    selectedJobId: assistantJobId || centreDeliveries[0]?.id || null,
                    language: state.language,
                  }),
                )
              }
              className="min-h-[42px] px-4 py-2 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs sm:text-sm font-semibold cursor-pointer"
            >
              {t.extras.assistantAskBtn}
            </button>
          </div>

          {assistantReply && (
            <div className="bg-[#EFF7F4] border border-[#C6E6DA] rounded-xl p-4 space-y-2.5 text-sm text-[#154334] whitespace-pre-line">
              <div>{assistantReply.text}</div>
              {assistantReply.location && (
                <a
                  href={assistantReply.location.osmUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#139A78] hover:underline"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>
                    {t.extras.openInOsm} ({assistantReply.location.lat.toFixed(4)},{' '}
                    {assistantReply.location.lng.toFixed(4)})
                  </span>
                </a>
              )}
            </div>
          )}
        </div>
      )}

      {/* SUB-PAGE 5: Facility Settings Form */}
      {subPage === 'facility' && activeCentre && (
        <div className="w-full editorial-card p-5 sm:p-6 space-y-5">
          <div className="pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-lg font-bold text-[#2A2F38] inline-flex items-center gap-2">
              <Settings2 className="w-5 h-5 text-[#139A78]" />
              <span>{t.extras.facilitySettings} · {activeCentre.name}</span>
            </h3>
            <p className="text-xs text-[#52525B] mt-1">
              {t.centre.dignityCaption} · {activeCentre.neighbourhood}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
            <label className="p-3.5 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] flex items-center justify-between gap-3 cursor-pointer">
              <span className="font-semibold text-[#2A2F38]">
                {activeCentre.isOpen ? t.common.open : t.common.closed}
              </span>
              <input
                type="checkbox"
                checked={activeCentre.isOpen}
                onChange={(e) =>
                  updateCentreProfile(activeCentre.id, { isOpen: e.target.checked })
                }
                className="w-4 h-4 accent-[#139A78]"
              />
            </label>

            <div className="p-3.5 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] flex items-center justify-between gap-3">
              <span className="font-semibold text-[#2A2F38]">{t.centre.openUntil}</span>
              <input
                type="time"
                value={activeCentre.openUntil}
                onChange={(e) =>
                  updateCentreProfile(activeCentre.id, { openUntil: e.target.value })
                }
                className="min-h-[36px] px-2.5 rounded-lg border border-[#EAE6DD] bg-white font-mono text-xs"
              />
            </div>

            <div className="p-3.5 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] flex items-center justify-between gap-3">
              <span className="font-semibold text-[#2A2F38]">{t.centre.capacityPeople}</span>
              <input
                type="number"
                min={5}
                max={500}
                value={activeCentre.capacity}
                onChange={(e) =>
                  updateCentreProfile(activeCentre.id, {
                    capacity: Math.max(5, Number(e.target.value) || 10),
                  })
                }
                className="w-24 min-h-[36px] px-2.5 rounded-lg border border-[#EAE6DD] bg-white font-mono text-xs tabular-nums"
              />
            </div>

            <label className="p-3.5 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] flex items-center justify-between gap-3 cursor-pointer">
              <span className="font-semibold text-[#2A2F38]">{t.extras.coldStorage}</span>
              <input
                type="checkbox"
                checked={activeCentre.supportsCold ?? true}
                onChange={(e) =>
                  updateCentreProfile(activeCentre.id, { supportsCold: e.target.checked })
                }
                className="w-4 h-4 accent-[#139A78]"
              />
            </label>

            <label className="sm:col-span-2 p-3.5 rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] flex items-center justify-between gap-3 cursor-pointer">
              <span className="font-semibold text-[#2A2F38]">{t.extras.hotHolding}</span>
              <input
                type="checkbox"
                checked={activeCentre.supportsHot ?? true}
                onChange={(e) =>
                  updateCentreProfile(activeCentre.id, { supportsHot: e.target.checked })
                }
                className="w-4 h-4 accent-[#139A78]"
              />
            </label>
          </div>
        </div>
      )}

      <CustodyModal
        batchId={custodyModal?.batchId ?? null}
        jobId={custodyModal?.jobId ?? null}
        actorRole="centre"
        onClose={() => setCustodyModal(null)}
      />

      <BillQrModal
        batchId={billModal?.batchId ?? null}
        jobId={billModal?.jobId ?? null}
        onClose={() => setBillModal(null)}
      />
    </div>
  );
};
