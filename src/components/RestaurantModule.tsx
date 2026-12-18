import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Camera,
  Clock,
  Sparkles,
  AlertOctagon,
  CheckCircle2,
  Box,
  Loader2,
  Image as ImageIcon,
  ShieldAlert,
  ShieldCheck,
  ArrowRight,
  Receipt,
  ClipboardCheck,
  Package,
  Warehouse,
  Send,
} from 'lucide-react';
import type {
  DietType,
  FoodBatch,
  FoodCategory,
  GeminiPhotoAnalysis,
  SourceBillMeta,
  StorageMethod,
} from '../types';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import {
  TRANSLATIONS,
  localizeAllergen,
  localizeDiet,
  localizeFoodCategory,
  localizeStage,
} from '../i18n/translations';
import { computeSpoilage, evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { StatusIndicator } from './StatusIndicator';
import { QrCodeBox } from './QrCodeBox';
import { CustodyModal } from './CustodyModal';
import { BillQrModal } from './BillQrModal';
import { InlineQualityTwinCard } from './InlineQualityTwinCard';
import { SubPageBar } from './SubPageBar';
import { generateSamplePosBillDataUrl } from '../lib/billQrEngine';

import { estimateRoadTravel } from '../lib/matchingEngine';

interface RestaurantModuleProps {
  onOpenTwin: (batchId: string) => void;
  prefillStepAServings?: number | null;
  onConsumePrefill?: () => void;
}

type KitchenSubPage =
  | 'closing'
  | 'preclose'
  | 'scan'
  | 'twin3d'
  | 'sendhub'
  | 'batches';

const SAMPLE_KITCHEN_IMAGE = '/src/assets/images/surplus_meal_sample_1797331991059.jpg';
const ALLERGEN_OPTIONS = ['Gluten', 'Dairy', 'Peanuts', 'Nuts', 'Soy', 'Shellfish'];

const FOOD_CATEGORIES: FoodCategory[] = [
  'South Indian Thali (Rice, Dal, Sabzi, Roti)',
  'Rice & Sambar',
  'Biryani / Pulav',
  'Non-Veg Curry & Rice',
  'Dry Sabzi & Chapati',
  'Curd Rice & Sides',
];

async function urlToBase64(url: string): Promise<{ base64: string; mimeType: string }> {
  const res = await fetch(url);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      resolve({ base64: result, mimeType: blob.type || 'image/jpeg' });
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export const RestaurantModule: React.FC<RestaurantModuleProps> = ({
  onOpenTwin,
  prefillStepAServings,
  onConsumePrefill,
}) => {
  const {
    state,
    referenceTimeMs,
    setActiveRestaurantId,
    addExpectedSurplus,
    confirmClosingBatch,
    sendBatchToHub,
    openBatchTwin,
    fulfillAdminKitchenRequest,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];

  const areaRestaurants = useMemo(
    () => state.restaurants.filter((r) => r.areaId === state.activeAreaId),
    [state.restaurants, state.activeAreaId],
  );

  const activeRest =
    areaRestaurants.find((r) => r.id === state.activeRestaurantId) ?? areaRestaurants[0];

  const activeHub = useMemo(
    () =>
      state.hubs.find((h) => h.areaId === (activeRest?.areaId ?? state.activeAreaId)) ??
      state.hubs[0],
    [state.hubs, activeRest, state.activeAreaId],
  );

  const hubDistance = useMemo(() => {
    if (!activeRest || !activeHub) return null;
    return estimateRoadTravel(activeRest.location, activeHub.location);
  }, [activeRest, activeHub]);

  const [subPage, setSubPage] = useState<KitchenSubPage>('preclose');
  const [custodyBatchId, setCustodyBatchId] = useState<string | null>(null);
  const [billBatchId, setBillBatchId] = useState<string | null>(null);

  // Step A state (2-3 hrs before closing)
  const [stepADish, setStepADish] = useState<string>(
    'Steamed Rice, Sambar, Beans Palya & Roti',
  );
  const [stepADiet, setStepADiet] = useState<DietType>('veg');
  const [stepAServings, setStepAServings] = useState<string>('35');
  const [stepACategory, setStepACategory] = useState<FoodCategory>(
    'South Indian Thali (Rice, Dal, Sabzi, Roti)',
  );

  useEffect(() => {
    if (typeof prefillStepAServings === 'number' && prefillStepAServings > 0) {
      setStepAServings(String(Math.max(1, prefillStepAServings)));
      setSubPage('preclose');
      onConsumePrefill?.();
    }
  }, [prefillStepAServings, onConsumePrefill]);

  // Step B state (At closing confirmation + Photo or POS bill capture)
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [upgradeExpectedId, setUpgradeExpectedId] = useState<string>('');
  const [captureMode, setCaptureMode] = useState<'photo' | 'bill'>('photo');
  const [photoPreview, setPhotoPreview] = useState<string>('');
  const [analyzing, setAnalyzing] = useState<boolean>(false);
  const [geminiError, setGeminiError] = useState<string>('');
  const [geminiResult, setGeminiResult] = useState<GeminiPhotoAnalysis | null>(null);
  const [sourceBillMeta, setSourceBillMeta] = useState<SourceBillMeta | null>(null);

  const [dishSummary, setDishSummary] = useState<string>(
    'Steamed Rice, Dal Tadka, Mixed Veg Sabzi, Chapati',
  );
  const [diet, setDiet] = useState<DietType>('veg');
  const [foodCategory, setFoodCategory] = useState<FoodCategory>(
    'South Indian Thali (Rice, Dal, Sabzi, Roti)',
  );
  const [confirmedServings, setConfirmedServings] = useState<string>('30');
  const [cookedMinutesAgo, setCookedMinutesAgo] = useState<string>('60');
  const [hasCookedTime, setHasCookedTime] = useState<boolean>(true);
  const [storageMethod, setStorageMethod] = useState<StorageMethod>('covered');
  const [startTempC, setStartTempC] = useState<string>('80');
  const [allergens, setAllergens] = useState<string[]>(['Gluten']);
  const [pickupStart, setPickupStart] = useState<string>('21:30');
  const [pickupEnd, setPickupEnd] = useState<string>('22:15');
  const [dispatchTarget, setDispatchTarget] = useState<'auto' | 'hub'>('auto');
  const [sourceKind, setSourceKind] = useState<FoodBatch['sourceKind']>('restaurant');
  const [sourceEventName, setSourceEventName] = useState<string>('');
  const [hubEventDish, setHubEventDish] = useState<string>(
    'Karnataka Veg Feast — Steamed Rice, Sambar, Pulao & Chapati',
  );
  const [hubEventServings, setHubEventServings] = useState<string>('120');
  const [hubEventCookedMin, setHubEventCookedMin] = useState<string>('30');
  const [hubEventDiet, setHubEventDiet] = useState<DietType>('veg');
  const [hubTransportMode, setHubTransportMode] = useState<'driver' | 'self-drop'>('driver');
  const [submitError, setSubmitError] = useState<string>('');
  const [lastConfirmedNotice, setLastConfirmedNotice] = useState<{
    batchId: string;
    servings: number;
    driverName: string;
  } | null>(null);

  const expectedBatchesForKitchen = useMemo(
    () =>
      state.batches.filter(
        (b) =>
          activeRest &&
          b.restaurantId === activeRest.id &&
          b.stage === 'Expected',
      ),
    [state.batches, activeRest],
  );

  const restaurantBatches = useMemo(() => {
    if (!activeRest) return [];
    return state.batches.filter(
      (b) => b.restaurantId === activeRest.id && b.stage !== 'Expired',
    );
  }, [state.batches, activeRest]);

  const sentToHubBatches = useMemo(() => {
    if (!activeRest) return [];
    return restaurantBatches.filter((b) => {
      if (b.directToHub || b.stage === 'At hub') return true;
      return state.deliveries.some(
        (j) =>
          j.batchId === b.id &&
          j.status !== 'Cancelled' &&
          j.stops.some((s) => s.kind === 'dropoff-hub'),
      );
    });
  }, [activeRest, restaurantBatches, state.deliveries]);

  const readyToSendHubBatches = useMemo(() => {
    const sentIds = new Set(sentToHubBatches.map((b) => b.id));
    return restaurantBatches.filter(
      (b) =>
        !sentIds.has(b.id) &&
        (b.stage === 'Confirmed' || b.stage === 'Matched') &&
        b.confirmedServings - b.allocatedServings > 0,
    );
  }, [restaurantBatches, sentToHubBatches]);

  const incomingAdminRequests = useMemo(() => {
    if (!activeRest) return [];
    return (state.kitchenRequests ?? []).filter(
      (kr) => kr.restaurantId === activeRest.id && kr.status === 'Requested',
    );
  }, [state.kitchenRequests, activeRest]);

  const parsedCookedMins =
    cookedMinutesAgo.trim() !== '' ? Math.max(0, Number(cookedMinutesAgo)) : 30;
  const parsedStartTemp =
    startTempC.trim() !== '' ? Math.max(30, Number(startTempC)) : 80;

  const safetyPreview = useMemo(() => {
    const parsedQty = Math.max(1, Number(confirmedServings) || 30);
    return computeSpoilage({
      foodCategory,
      startTempC: parsedStartTemp,
      roomTempC: 27,
      humidity: 61,
      covered: storageMethod !== 'uncovered',
      storageMethod,
      servingsCount: parsedQty,
      elapsedMinutes: parsedCookedMins,
    });
  }, [foodCategory, parsedStartTemp, storageMethod, confirmedServings, parsedCookedMins]);

  const handleStepASubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRest || !stepADish.trim()) return;
    const servingsNum = Math.max(1, Number(stepAServings) || 1);
    const created = addExpectedSurplus({
      restaurantId: activeRest.id,
      dishSummary: stepADish.trim(),
      diet: stepADiet,
      expectedServings: servingsNum,
      foodCategory: stepACategory,
    });
    if (created) {
      setStepADish('');
      setStepAServings('');
      setStepADiet('veg');
      setStepACategory('South Indian Thali (Rice, Dal, Sabzi, Roti)');
    }
  };

  const runGeminiPhotoAnalysis = async (base64Data: string, mimeType: string) => {
    setAnalyzing(true);
    setGeminiError('');
    try {
      const res = await fetch('/api/analyze-food', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Data,
          mimeType,
          notes: `Restaurant: ${activeRest?.name ?? 'Bengaluru Kitchen'}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGeminiError(
          data.error ||
            'Visual analysis could not complete. You can enter dish details in the Closing Surplus Form.',
        );
        return;
      }
      const analysis = data as GeminiPhotoAnalysis;
      setGeminiResult(analysis);
      setDishSummary(analysis.dishes.join(', '));
      setDiet(analysis.dietGuess);
      setConfirmedServings(String(analysis.estimatedServings));
      if (!cookedMinutesAgo) {
        setCookedMinutesAgo('45');
        setHasCookedTime(true);
      }
      if (!startTempC) setStartTempC('80');
      if (!pickupStart) setPickupStart('21:30');
      if (!pickupEnd) setPickupEnd('22:15');
    } catch {
      setGeminiError(
        'Network error reaching photo analysis service. Enter details in the Closing Surplus Form instead.',
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const runGeminiBillAnalysis = async (base64Data: string, mimeType: string) => {
    setAnalyzing(true);
    setGeminiError('');
    try {
      const res = await fetch('/api/analyze-bill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: base64Data,
          mimeType,
          notes: `Restaurant: ${activeRest?.name ?? 'Bengaluru Kitchen'}`,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setGeminiError(
          data.error ||
            'POS bill OCR could not complete. Enter items and servings in the Closing Surplus Form.',
        );
        return;
      }
      const extracted = data as SourceBillMeta & {
        totalServingsEstimate?: number;
        dietGuess?: DietType;
        foodCategoryGuess?: FoodCategory;
      };
      setSourceBillMeta({
        billNumber: extracted.billNumber,
        vendorName: extracted.vendorName,
        vendorGstin: extracted.vendorGstin,
        billTimestamp: extracted.billTimestamp,
        hsnSacCode: extracted.hsnSacCode || '996331',
        lineItems: extracted.lineItems ?? [],
        subtotalInr: extracted.subtotalInr ?? 0,
        taxInr: extracted.taxInr ?? 0,
        grandTotalInr: extracted.grandTotalInr ?? 0,
        confidence: extracted.confidence ?? 85,
      });
      setGeminiResult(null);
      if (extracted.lineItems?.length > 0) {
        setDishSummary(extracted.lineItems.map((i) => i.dish).join(', '));
      }
      if (extracted.dietGuess) setDiet(extracted.dietGuess);
      if (
        extracted.foodCategoryGuess &&
        FOOD_CATEGORIES.includes(extracted.foodCategoryGuess)
      ) {
        setFoodCategory(extracted.foodCategoryGuess);
      }
      if (extracted.totalServingsEstimate) {
        setConfirmedServings(String(extracted.totalServingsEstimate));
      }
      if (!cookedMinutesAgo) {
        setCookedMinutesAgo('45');
        setHasCookedTime(true);
      }
      if (!startTempC) setStartTempC('80');
      if (!pickupStart) setPickupStart('21:30');
      if (!pickupEnd) setPickupEnd('22:15');
    } catch {
      setGeminiError(
        'Network error reaching POS bill OCR service. Manual entry remains active.',
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setLastConfirmedNotice(null);
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      setPhotoPreview(dataUrl);
      if (captureMode === 'bill') {
        void runGeminiBillAnalysis(dataUrl, file.type || 'image/png');
      } else {
        setSourceBillMeta(null);
        void runGeminiPhotoAnalysis(dataUrl, file.type || 'image/jpeg');
      }
    };
    reader.readAsDataURL(file);
  };

  const handleTrySamplePhoto = async () => {
    setLastConfirmedNotice(null);
    setCaptureMode('photo');
    setSourceBillMeta(null);
    setPhotoPreview(SAMPLE_KITCHEN_IMAGE);
    if (!cookedMinutesAgo) {
      setCookedMinutesAgo('45');
      setHasCookedTime(true);
    }
    if (!startTempC) setStartTempC('80');
    if (!pickupStart) setPickupStart('21:30');
    if (!pickupEnd) setPickupEnd('22:15');
    try {
      const { base64, mimeType } = await urlToBase64(SAMPLE_KITCHEN_IMAGE);
      await runGeminiPhotoAnalysis(base64, mimeType);
    } catch {
      setGeminiError('Could not read sample photo. You may enter batch details manually.');
    }
  };

  const handleTrySamplePosBill = async () => {
    setLastConfirmedNotice(null);
    setCaptureMode('bill');
    const billDataUrl = generateSamplePosBillDataUrl(activeRest?.name ?? 'MTR Jayanagar');
    if (!billDataUrl) return;
    setPhotoPreview(billDataUrl);
    if (!cookedMinutesAgo) {
      setCookedMinutesAgo('45');
      setHasCookedTime(true);
    }
    if (!startTempC) setStartTempC('80');
    if (!pickupStart) setPickupStart('21:30');
    if (!pickupEnd) setPickupEnd('22:15');
    await runGeminiBillAnalysis(billDataUrl, 'image/png');
  };

  const handleSelectExpectedToConfirm = (batchId: string) => {
    setUpgradeExpectedId(batchId);
    setSubPage('closing');
    setLastConfirmedNotice(null);
    const found = state.batches.find((b) => b.id === batchId);
    if (found) {
      setActiveRestaurantId(found.restaurantId);
      setDishSummary(found.dishSummary);
      setDiet(found.diet);
      setFoodCategory(found.foodCategory);
      setConfirmedServings(String(found.expectedServings));
      setAllergens(found.allergens);
      if (!cookedMinutesAgo) {
        setCookedMinutesAgo('45');
        setHasCookedTime(true);
      }
      if (!startTempC) setStartTempC('80');
      if (!pickupStart) setPickupStart(found.pickupWindowStart || '21:30');
      if (!pickupEnd) setPickupEnd(found.pickupWindowEnd || '22:15');
    }
  };

  const toggleAllergen = (item: string) => {
    setAllergens((prev) =>
      prev.includes(item) ? prev.filter((a) => a !== item) : [...prev, item],
    );
  };

  const handleConfirmBatch = (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitError('');
    if (!activeRest) return;
    if (!dishSummary.trim() || !confirmedServings.trim()) {
      setSubmitError('Please enter dish details and servings before confirming.');
      return;
    }
    if (!hasCookedTime || !cookedMinutesAgo.trim()) {
      setSubmitError('Cooked time is mandatory. Please confirm when this batch was cooked.');
      return;
    }
    if (safetyPreview.status === 'DO_NOT_SERVE') {
      setSubmitError(t.restaurant.blockRedWarning);
      return;
    }

    const servingsCount = Math.max(1, Number(confirmedServings) || 1);
    const cookedAgoNum = Math.max(1, Number(cookedMinutesAgo) || 30);
    const startTempNum = Math.max(30, Number(startTempC) || 80);

    const cookedAtIso = new Date(referenceTimeMs - cookedAgoNum * 60000).toISOString();
    const res = confirmClosingBatch({
      existingBatchId: upgradeExpectedId || undefined,
      restaurantId: activeRest.id,
      dishSummary: dishSummary.trim(),
      dishes: dishSummary.split(',').map((s) => s.trim()).filter(Boolean),
      foodCategory,
      diet,
      allergens,
      confirmedServings: servingsCount,
      cookedAt: cookedAtIso,
      startTempC: startTempNum,
      roomTempC: 27,
      humidity: 61,
      storageMethod,
      pickupWindowStart: pickupStart || '21:30',
      pickupWindowEnd: pickupEnd || activeRest.closingTime || '22:15',
      photoDataUrl: photoPreview || undefined,
      geminiAnalysis: geminiResult ?? undefined,
      sourceBillMeta: sourceBillMeta ?? undefined,
      dispatchTarget,
      sourceKind,
      sourceEventName: sourceEventName.trim() || undefined,
    });

    if (!res.ok) {
      setSubmitError(res.error || 'Could not confirm batch.');
    } else {
      setLastConfirmedNotice({
        batchId: res.batch?.id ?? 'Batch',
        servings: servingsCount,
        driverName: res.driverName ?? 'Delivery Partner',
      });
      setUpgradeExpectedId('');
      setGeminiResult(null);
      setSourceBillMeta(null);
      setGeminiError('');
      setPhotoPreview('');
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      setDishSummary('');
      setConfirmedServings('');
      setDiet('veg');
      setFoodCategory('South Indian Thali (Rice, Dal, Sabzi, Roti)');
      setCookedMinutesAgo('');
      setHasCookedTime(false);
      setStorageMethod('covered');
      setStartTempC('');
      setAllergens([]);
      setPickupStart('');
      setPickupEnd('');
      setDispatchTarget('auto');
      setSourceEventName('');
      setSubmitError('');
    }
  };

  const handleDirectHubDispatch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeRest || !hubEventDish.trim()) return;
    const servNum = Math.max(1, Math.min(600, Number(hubEventServings) || 80));
    const cookedMin = Math.max(1, Number(hubEventCookedMin) || 30);
    const cookedAtIso = new Date(referenceTimeMs - cookedMin * 60000).toISOString();

    const res = confirmClosingBatch({
      restaurantId: activeRest.id,
      dishSummary: hubEventDish.trim(),
      dishes: hubEventDish.split(',').map((s) => s.trim()).filter(Boolean),
      foodCategory: 'South Indian Thali (Rice, Dal, Sabzi, Roti)',
      diet: hubEventDiet,
      allergens: [],
      confirmedServings: servNum,
      cookedAt: cookedAtIso,
      startTempC: 83,
      roomTempC: 27,
      humidity: 58,
      storageMethod: 'insulated-hotbox',
      pickupWindowStart: '21:15',
      pickupWindowEnd: activeRest.closingTime || '22:30',
      dispatchTarget: 'hub',
      sourceKind: sourceKind === 'restaurant' ? 'hotel' : sourceKind,
      sourceEventName: sourceEventName.trim() || undefined,
    });

    if (res.ok && res.batch && hubTransportMode === 'self-drop') {
      sendBatchToHub({
        batchId: res.batch.id,
        sourceKind: sourceKind === 'restaurant' ? 'hotel' : sourceKind,
        sourceEventName: sourceEventName.trim() || undefined,
        transportMode: 'self-drop',
      });
    }
    if (res.ok) {
      setSourceEventName('');
    }
  };

  const navItems: {
    id: KitchenSubPage;
    label: string;
    count?: number;
    icon: React.ReactNode;
    accent?: 'green' | 'amber' | 'neutral';
  }[] = [
    {
      id: 'preclose',
      label: 'Pre-Close Notice',
      count: expectedBatchesForKitchen.length,
      accent: 'amber',
      icon: <Clock className="w-3.5 h-3.5" />,
    },
    {
      id: 'closing',
      label: 'Closing Surplus Form',
      icon: <ClipboardCheck className="w-3.5 h-3.5" />,
    },
    {
      id: 'scan',
      label: 'Photo & POS Bill',
      icon: <Camera className="w-3.5 h-3.5" />,
    },
    {
      id: 'twin3d',
      label: '3D Quality Check',
      icon: <Box className="w-3.5 h-3.5" />,
    },
    {
      id: 'batches',
      label: 'My Batches & QR',
      count: restaurantBatches.length,
      accent: 'green',
      icon: <Package className="w-3.5 h-3.5" />,
    },
    {
      id: 'sendhub',
      label: 'Sent to Hub',
      count: sentToHubBatches.length,
      accent: 'green',
      icon: <Warehouse className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Compact Kitchen Header + Sub-Page Tabs */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[11px] text-[#6B7280] truncate">
              {activeRest?.neighbourhood} · {t.common.closes} {activeRest?.closingTime ?? '22:00'} · {state.requests.filter(r=>r.areaId===activeRest?.areaId && r.status!=='Delivered').reduce((n,r)=>n+Math.max(0,r.servingsNeeded-r.servingsAllocated),0)} {t.common.servings} {t.common.needed}
            </div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38] leading-tight">
              {t.restaurant.heading}
            </h2>
          </div>

          <select
            id="rest-picker"
            aria-label="Active Kitchen"
            value={activeRest?.id ?? ''}
            onChange={(e) => setActiveRestaurantId(e.target.value)}
            className="w-full sm:w-auto min-h-[40px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs md:text-sm font-semibold text-[#2A2F38]"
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
          ariaLabel="Kitchen workflow pages"
        />
      </div>

      {/* Incoming Admin Direct Meal Requests for this Kitchen */}
      {incomingAdminRequests.length > 0 && (
        <div className="bg-[#FFF7F5] border border-[#EA6C53]/40 rounded-2xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs font-bold text-[#9A3412] inline-flex items-center gap-2">
              <Send className="w-4 h-4 text-[#EA6C53]" />
              <span>
                Direct Admin Meal Requests for {activeRest?.name} ({incomingAdminRequests.length})
              </span>
            </div>
            <span className="text-[11px] text-[#7C2D12]">
              Confirm to package &amp; dispatch immediately
            </span>
          </div>

          <div className="space-y-2">
            {incomingAdminRequests.map((kr) => (
              <div
                key={kr.id}
                className="rounded-xl bg-white border border-[#FED7AA] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <div className="font-bold text-[#17231D]">
                    {kr.servingsRequested} {localizeDiet(kr.diet, state.language)} servings ·{' '}
                    <span className="text-[#EA6C53]">
                      {kr.dispatchMode === 'collect-at-hub'
                        ? 'Collect at Zone Hub'
                        : 'Direct to Shelter'}
                    </span>
                  </div>
                  <div className="text-[#525E58] truncate">
                    {kr.dishPreference}
                    {kr.targetCentreName ? ` -> ${kr.targetCentreName}` : ''}
                  </div>
                  {kr.note && (
                    <div className="text-[11px] text-[#6B7280]">{kr.note}</div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => fulfillAdminKitchenRequest(kr.id)}
                  className="min-h-[36px] px-3.5 py-1.5 rounded-lg bg-[#157A4C] hover:bg-[#11633E] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirm &amp; Supply Batch</span>
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Single Focused Sub-Page Viewport */}
      <AnimatePresence mode="wait">
        {/* SUB-PAGE 1: Closing Surplus Form (Focused Real Operational Form) */}
        {subPage === 'closing' && (
          <motion.form
            key="sub-closing"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            onSubmit={handleConfirmBatch}
            className="w-full editorial-card p-5 sm:p-6 space-y-5"
          >
            <div className="pb-4 border-b border-[#EAE6DD] flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="font-display text-lg font-bold text-[#2A2F38]">
                  {t.restaurant.stepBTitle}
                </h3>
                <p className="text-xs text-[#52525B] mt-1">{t.restaurant.stepBDesc}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {upgradeExpectedId && (
                  <button
                    type="button"
                    onClick={() => setUpgradeExpectedId('')}
                    className="text-xs font-semibold text-[#C86D0B] underline cursor-pointer"
                  >
                    Upgrading {upgradeExpectedId} (Clear)
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSubPage('scan')}
                  className="min-h-[34px] px-3 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-xs font-semibold text-[#154334] inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5 text-[#139A78]" />
                  <span>{photoPreview ? 'Scan Attached · Edit' : 'Attach Photo / POS Bill'}</span>
                </button>
              </div>
            </div>

            {lastConfirmedNotice && (
              <div className="rounded-xl bg-[#EFF7F4] border border-[#C6E6DA] p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 text-xs">
                  <CheckCircle2 className="w-5 h-5 text-[#139A78] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-bold text-[#154334]">
                      {lastConfirmedNotice.batchId} · {t.restaurant.confirmationBannerTitle}
                    </div>
                    <div className="text-[#4C5D54]">
                      {lastConfirmedNotice.servings} {t.common.servings} ·{' '}
                      {t.restaurant.confirmationBannerDriver}:{' '}
                      <strong className="text-[#154334]">{lastConfirmedNotice.driverName}</strong>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => setBillBatchId(lastConfirmedNotice.batchId)}
                    className="min-h-[34px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Receipt className="w-3.5 h-3.5" />
                    <span>{t.extras.billQrBtn}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSubPage('batches')}
                    className="min-h-[34px] px-3 py-1 rounded-lg border border-[#C6E6DA] bg-white hover:bg-[#FAF8F3] text-[#154334] text-xs font-semibold cursor-pointer"
                  >
                    View Batches →
                  </button>
                </div>
              </div>
            )}

            {(geminiResult || sourceBillMeta) && (
              <div className="rounded-lg bg-[#EFF7F4] border border-[#C6E6DA] px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs">
                <span className="text-[#154334] font-medium truncate">
                  {sourceBillMeta
                    ? `Linked POS Bill ${sourceBillMeta.billNumber} (HSN ${sourceBillMeta.hsnSacCode}) · ₹${sourceBillMeta.grandTotalInr.toLocaleString('en-IN')}`
                    : `Visual Estimate Loaded (${geminiResult?.confidence}% confidence)`}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setGeminiResult(null);
                    setSourceBillMeta(null);
                    setPhotoPreview('');
                  }}
                  className="text-[#6B7280] hover:text-[#B91C1C] font-semibold shrink-0 cursor-pointer"
                >
                  Remove
                </button>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.confirmedDishesLabel}
                </label>
                <input
                  type="text"
                  required
                  value={dishSummary}
                  placeholder={t.restaurant.dishPlaceholder}
                  onChange={(e) => {
                    setDishSummary(e.target.value);
                    if (lastConfirmedNotice) setLastConfirmedNotice(null);
                  }}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.finalServingsLabel}
                </label>
                <input
                  type="number"
                  min={1}
                  max={500}
                  required
                  value={confirmedServings}
                  placeholder="30"
                  onChange={(e) => setConfirmedServings(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums text-[#2A2F38]"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.dietClassLabel}
                </label>
                <select
                  value={diet}
                  onChange={(e) => setDiet(e.target.value as DietType)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm text-[#2A2F38]"
                >
                  <option value="veg">{localizeDiet('veg', state.language)}</option>
                  <option value="non-veg">{localizeDiet('non-veg', state.language)}</option>
                  <option value="mixed">{localizeDiet('mixed', state.language)}</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.cookedAgoLabel}
                </label>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={480}
                    required
                    value={cookedMinutesAgo}
                    placeholder="45"
                    onChange={(e) => {
                      setCookedMinutesAgo(e.target.value);
                      setHasCookedTime(e.target.value.trim() !== '');
                    }}
                    className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums text-[#2A2F38]"
                  />
                  <span className="text-xs text-[#52525B] shrink-0">{t.restaurant.minAgo}</span>
                </div>
                <div className="flex flex-wrap gap-2.5 mt-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setCookedMinutesAgo('45');
                      setHasCookedTime(true);
                    }}
                    className="text-[11px] font-medium text-[#154334] hover:underline cursor-pointer"
                  >
                    45m ({t.status.SAFE})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCookedMinutesAgo('160');
                      setHasCookedTime(true);
                    }}
                    className="text-[11px] font-medium text-[#B45309] hover:underline cursor-pointer"
                  >
                    160m ({t.status.USE_NOW})
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCookedMinutesAgo('290');
                      setHasCookedTime(true);
                    }}
                    className="text-[11px] font-medium text-[#B91C1C] hover:underline cursor-pointer"
                  >
                    290m ({t.status.DO_NOT_SERVE})
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.storageAndTempLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={storageMethod}
                    onChange={(e) => setStorageMethod(e.target.value as StorageMethod)}
                    className="min-h-[44px] px-2.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
                  >
                    <option value="covered">{t.restaurant.coveredVessel}</option>
                    <option value="insulated-hotbox">{t.restaurant.insulatedHotbox}</option>
                    <option value="uncovered">{t.restaurant.uncovered}</option>
                  </select>
                  <div className="relative">
                    <input
                      type="number"
                      min={40}
                      max={98}
                      value={startTempC}
                      placeholder="80"
                      onChange={(e) => setStartTempC(e.target.value)}
                      className="w-full min-h-[44px] px-2.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums text-[#2A2F38]"
                    />
                    <span className="absolute right-2.5 top-3 text-xs text-[#6B7280]">°C</span>
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.coolingProfileLabel}
                </label>
                <select
                  value={foodCategory}
                  onChange={(e) => setFoodCategory(e.target.value as FoodCategory)}
                  className="w-full min-h-[44px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-medium text-[#2A2F38]"
                >
                  {FOOD_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {localizeFoodCategory(c, state.language)}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.pickupWindowLabel}
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="time"
                    value={pickupStart}
                    onChange={(e) => setPickupStart(e.target.value)}
                    className="min-h-[44px] px-2.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono text-[#2A2F38]"
                  />
                  <input
                    type="time"
                    value={pickupEnd}
                    onChange={(e) => setPickupEnd(e.target.value)}
                    className="min-h-[44px] px-2.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono text-[#2A2F38]"
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <div className="text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.allergensPresentLabel}
                </div>
                <div className="flex flex-wrap gap-2">
                  {ALLERGEN_OPTIONS.map((item) => {
                    const active = allergens.includes(item);
                    return (
                      <button
                        key={item}
                        type="button"
                        onClick={() => toggleAllergen(item)}
                        className={`min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[#154334] text-white border-[#154334]'
                            : 'bg-[#FAF8F3] text-[#52525B] border-[#EAE6DD] hover:border-[#154334]'
                        }`}
                      >
                        {localizeAllergen(item, state.language)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            {/* Live Time-Temperature Safety Gate */}
            <div
              className={`rounded-xl p-4 border flex flex-wrap items-center justify-between gap-3 ${
                safetyPreview.status === 'DO_NOT_SERVE'
                  ? 'bg-[#FEF2F2] border-[#FCA5A5]'
                  : safetyPreview.status === 'USE_NOW'
                    ? 'bg-[#FFFBEB] border-[#FCD34D]'
                    : 'bg-[#EFF7F4] border-[#C6E6DA]'
              }`}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-3">
                  <StatusIndicator status={safetyPreview.status} />
                  <span className="text-xs font-mono text-[#154334] tabular-nums">
                    {safetyPreview.tempC}°C · {t.common.dangerClock} {safetyPreview.dangerMinutes}m · {t.common.safeLeft} {safetyPreview.safeTimeLeftMinutes}m
                  </span>
                </div>
                <p className="text-xs text-[#4C5D54]">{safetyPreview.statusReason}</p>
              </div>
              <button
                type="button"
                onClick={() => setSubPage('twin3d')}
                className="min-h-[34px] px-3 py-1 rounded-lg bg-white border border-[#C6E6DA] text-xs font-semibold text-[#154334] inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Box className="w-3.5 h-3.5 text-[#139A78]" />
                <span>3D Check</span>
              </button>
            </div>

            {/* Dispatch Mode: Auto-Match vs Sent Directly to Zone Hub */}
            <div className="rounded-xl border border-[#EAE6DD] bg-[#FAF8F3] p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-semibold text-[#2A2F38]">
                  Dispatch Destination & Source
                </span>
                <div className="inline-flex items-center p-0.5 bg-white rounded-lg border border-[#EAE6DD]">
                  <button
                    type="button"
                    onClick={() => setDispatchTarget('auto')}
                    className={`min-h-[30px] px-3 rounded-md text-xs font-semibold cursor-pointer ${
                      dispatchTarget === 'auto'
                        ? 'bg-[#154334] text-white'
                        : 'text-[#52525B]'
                    }`}
                  >
                    Smart Shelter Match
                  </button>
                  <button
                    type="button"
                    onClick={() => setDispatchTarget('hub')}
                    className={`min-h-[30px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                      dispatchTarget === 'hub'
                        ? 'bg-[#139A78] text-white'
                        : 'text-[#52525B]'
                    }`}
                  >
                    <Warehouse className="w-3 h-3" />
                    <span>Send Directly to Hub</span>
                  </button>
                </div>
              </div>

              {dispatchTarget === 'hub' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                      Source Type
                    </label>
                    <select
                      value={sourceKind ?? 'hotel'}
                      onChange={(e) => setSourceKind(e.target.value as FoodBatch['sourceKind'])}
                      className="w-full min-h-[38px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white text-xs font-semibold text-[#2A2F38]"
                    >
                      <option value="hotel">Hotel / Restaurant Kitchen</option>
                      <option value="marriage">Marriage / Function Hall</option>
                      <option value="event">Community / Corporate Event</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#52525B] mb-1">
                      Venue / Event Name (optional)
                    </label>
                    <input
                      type="text"
                      value={sourceEventName}
                      onChange={(e) => setSourceEventName(e.target.value)}
                      placeholder={activeRest?.name ?? 'e.g., Kalyana Mantapa'}
                      className="w-full min-h-[38px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white text-xs text-[#2A2F38]"
                    />
                  </div>
                </div>
              )}
            </div>

            {submitError && (
              <div className="rounded-lg bg-[#FEF2F2] border border-[#FCA5A5] px-3.5 py-2.5 text-xs font-semibold text-[#B91C1C] flex items-center gap-2">
                <AlertOctagon className="w-4 h-4 shrink-0" />
                <span>{submitError}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={safetyPreview.status === 'DO_NOT_SERVE'}
              className="w-full min-h-[48px] px-5 py-3 rounded-xl bg-[#154334] hover:bg-[#0E3125] disabled:bg-[#B91C1C]/40 disabled:cursor-not-allowed text-white text-sm font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <CheckCircle2 className="w-4.5 h-4.5" />
              <span>
                {safetyPreview.status === 'DO_NOT_SERVE'
                  ? t.restaurant.blockedRedBtn
                  : dispatchTarget === 'hub'
                    ? `Send Directly to ${activeHub?.name ?? 'Zone Hub'}`
                    : t.restaurant.listBatch}
              </span>
            </button>
          </motion.form>
        )}

        {/* SUB-PAGE 2: Pre-Close Notice (Step A Focused Form) */}
        {subPage === 'preclose' && (
          <motion.form
            key="sub-preclose"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            onSubmit={handleStepASubmit}
            className="w-full editorial-card p-5 sm:p-6 space-y-5"
          >
            <div className="flex items-start justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
              <div>
                <div className="text-xs font-semibold text-[#C86D0B]">
                  {t.common.closes} {activeRest?.closingTime ?? '22:00'}
                </div>
                <h3 className="font-display text-lg font-bold text-[#2A2F38] mt-0.5">
                  {t.restaurant.stepATitle}
                </h3>
                <p className="text-xs text-[#52525B] mt-1">{t.restaurant.stepADesc}</p>
              </div>
              <Clock className="w-5 h-5 text-[#E68A12] shrink-0" />
            </div>

            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.expectedDishLabel}
                </label>
                <input
                  type="text"
                  required
                  value={stepADish}
                  placeholder={t.restaurant.stepADishPlaceholder}
                  onChange={(e) => setStepADish(e.target.value)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm text-[#2A2F38]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                    {t.restaurant.dietLabel}
                  </label>
                  <select
                    value={stepADiet}
                    onChange={(e) => setStepADiet(e.target.value as DietType)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm text-[#2A2F38]"
                  >
                    <option value="veg">{localizeDiet('veg', state.language)}</option>
                    <option value="non-veg">{localizeDiet('non-veg', state.language)}</option>
                    <option value="mixed">{localizeDiet('mixed', state.language)}</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                    {t.restaurant.estPeopleLabel}
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={400}
                    required
                    value={stepAServings}
                    placeholder="35"
                    onChange={(e) => setStepAServings(e.target.value)}
                    className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm font-mono tabular-nums text-[#2A2F38]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#52525B] mb-1.5">
                  {t.restaurant.foodCategoryLabel}
                </label>
                <select
                  value={stepACategory}
                  onChange={(e) => setStepACategory(e.target.value as FoodCategory)}
                  className="w-full min-h-[44px] px-3.5 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-sm text-[#2A2F38]"
                >
                  {FOOD_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {localizeFoodCategory(c, state.language)}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <button
                type="submit"
                className="flex-1 min-h-[46px] px-5 py-2.5 rounded-xl bg-[#E68A12] hover:bg-[#C86D0B] text-white text-sm font-semibold transition-colors cursor-pointer"
              >
                {t.restaurant.flagExpectedBtn}
              </button>
              <button
                type="button"
                onClick={() => setSubPage('closing')}
                className="min-h-[46px] px-4 py-2.5 rounded-xl border border-[#EAE6DD] text-[#154334] hover:bg-[#FAF8F3] text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span>{t.restaurant.goToStepB}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </div>

            {expectedBatchesForKitchen.length > 0 && (
              <div className="pt-4 border-t border-[#EAE6DD] space-y-2.5">
                <div className="text-xs font-semibold text-[#52525B]">
                  {t.restaurant.pendingExpectedTitle} ({expectedBatchesForKitchen.length})
                </div>
                <div className="space-y-2">
                  {expectedBatchesForKitchen.map((eb) => (
                    <button
                      key={eb.id}
                      type="button"
                      onClick={() => handleSelectExpectedToConfirm(eb.id)}
                      className="w-full text-left px-3.5 py-2.5 rounded-xl border border-[#EAE6DD] hover:border-[#E68A12] hover:bg-[#FEF9EC] text-xs transition-colors flex items-center justify-between gap-3 cursor-pointer"
                    >
                      <span className="truncate font-medium text-[#2A2F38]">
                        <span className="font-mono font-bold text-[#C86D0B]">{eb.id}</span> ·{' '}
                        {eb.dishSummary}
                      </span>
                      <span className="font-semibold text-[#C86D0B] shrink-0 inline-flex items-center gap-1">
                        {t.restaurant.confirmStepB} ~{eb.expectedServings}
                        <ArrowRight className="w-3.5 h-3.5" />
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </motion.form>
        )}

        {/* SUB-PAGE 3: Photo & POS Bill Scan */}
        {subPage === 'scan' && (
          <motion.div
            key="sub-scan"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            className="w-full editorial-card p-5 sm:p-6 space-y-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
              <div>
                <h3 className="font-display text-lg font-bold text-[#2A2F38]">
                  Meal Photo &amp; POS Bill Scanner
                </h3>
                <p className="text-xs text-[#52525B] mt-0.5">
                  Extract dish names, estimated portions, or GST/HSN bill line items — then review in Closing Surplus Form.
                </p>
              </div>
              <div className="inline-flex items-center p-0.5 bg-[#F3EFE6] rounded-lg border border-[#EAE6DD]">
                <button
                  type="button"
                  onClick={() => setCaptureMode('photo')}
                  className={`min-h-[34px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                    captureMode === 'photo' ? 'bg-white text-[#154334] shadow-xs' : 'text-[#52525B]'
                  }`}
                >
                  <Camera className="w-3.5 h-3.5" />
                  <span>{t.extras.foodPhotoMode}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCaptureMode('bill')}
                  className={`min-h-[34px] px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer ${
                    captureMode === 'bill' ? 'bg-white text-[#154334] shadow-xs' : 'text-[#52525B]'
                  }`}
                >
                  <Receipt className="w-3.5 h-3.5" />
                  <span>{t.extras.posBillMode}</span>
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <label className="min-h-[44px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-sm font-semibold inline-flex items-center gap-2 cursor-pointer transition-colors whitespace-nowrap">
                {captureMode === 'bill' ? <Receipt className="w-4 h-4" /> : <Camera className="w-4 h-4" />}
                <span>
                  {captureMode === 'bill' ? t.extras.scanPosBillBtn : t.restaurant.uploadPhoto}
                </span>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleFileChange}
                  className="sr-only"
                />
              </label>

              <button
                type="button"
                onClick={captureMode === 'bill' ? handleTrySamplePosBill : handleTrySamplePhoto}
                disabled={analyzing}
                className="min-h-[44px] px-4 py-2 rounded-xl border border-[#154334] text-[#154334] hover:bg-[#EFF7F4] text-sm font-semibold inline-flex items-center gap-2 transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
              >
                {captureMode === 'bill' ? <Receipt className="w-4 h-4" /> : <ImageIcon className="w-4 h-4" />}
                <span>
                  {captureMode === 'bill' ? t.extras.trySamplePosBill : t.restaurant.tryDemoPhoto}
                </span>
              </button>

              {analyzing && (
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#139A78]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>{t.restaurant.analyzingGemini}</span>
                </span>
              )}
            </div>

            {photoPreview ? (
              <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 items-start bg-[#FAF8F3] border border-[#EAE6DD] rounded-xl p-4">
                <div className="sm:col-span-5">
                  <img
                    src={photoPreview}
                    alt={captureMode === 'bill' ? 'Uploaded POS bill slip' : 'Uploaded surplus food tray'}
                    referrerPolicy="no-referrer"
                    className="w-full h-44 object-cover rounded-lg border border-[#EAE6DD] bg-white"
                  />
                </div>
                <div className="sm:col-span-7 space-y-3 text-xs">
                  {geminiResult && (
                    <div className="bg-white border border-[#EAE6DD] rounded-lg p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#154334] inline-flex items-center gap-1.5">
                          <Sparkles className="w-4 h-4 text-[#139A78]" />
                          <span>Visual Extraction Ready</span>
                        </span>
                        <span className="font-mono text-[#139A78] font-bold tabular-nums">
                          {geminiResult.confidence}% confidence
                        </span>
                      </div>
                      <p className="text-[#2A2F38]">
                        Dishes: <strong>{geminiResult.dishes.join(', ')}</strong>
                      </p>
                      <p className="text-[#52525B]">
                        Diet: <strong>{geminiResult.dietGuess}</strong> · Est.{' '}
                        <strong className="font-mono">{geminiResult.estimatedServings}</strong> servings
                      </p>
                    </div>
                  )}

                  {sourceBillMeta && (
                    <div className="bg-white border border-[#EAE6DD] rounded-lg p-3.5 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#154334] inline-flex items-center gap-1.5">
                          <Receipt className="w-4 h-4 text-[#139A78]" />
                          <span>POS Bill OCR ({sourceBillMeta.billNumber})</span>
                        </span>
                        <span className="font-mono text-[#139A78] font-bold tabular-nums">
                          ₹{sourceBillMeta.grandTotalInr.toLocaleString('en-IN')} · {sourceBillMeta.confidence}% OCR
                        </span>
                      </div>
                      <p className="text-[#52525B] font-mono text-[11px]">
                        HSN {sourceBillMeta.hsnSacCode}
                        {sourceBillMeta.vendorGstin ? ` · GSTIN ${sourceBillMeta.vendorGstin}` : ''} ·{' '}
                        {sourceBillMeta.lineItems.length} line items extracted
                      </p>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => setSubPage('closing')}
                    className="w-full min-h-[42px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-xs sm:text-sm font-semibold inline-flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <span>Use Extracted Details in Closing Form</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[#D8D1C2] bg-[#FAF8F3] p-8 text-center text-xs text-[#6B7280]">
                Upload a meal tray photo or thermal POS/KOT bill to auto-fill your Closing Surplus Form.
              </div>
            )}

            {geminiError && (
              <div className="rounded-lg bg-[#FEF2F2] border border-[#FECACA] px-3.5 py-2.5 text-xs text-[#991B1B] flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <strong>Scan unavailable:</strong> {geminiError}
                </div>
              </div>
            )}
          </motion.div>
        )}

        {/* SUB-PAGE 4: Dedicated 3D Quality Check */}
        {subPage === 'twin3d' && (
          <motion.div
            key="sub-twin3d"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            className="w-full space-y-4"
          >
            <InlineQualityTwinCard
              batchId={upgradeExpectedId || 'NEW-BATCH'}
              deviceId={`AS-${activeRest?.id ?? 'R01'}`}
              foodCategory={foodCategory}
              servingsCount={Math.max(1, Number(confirmedServings) || 30)}
              startTempC={parsedStartTemp}
              storageMethod={storageMethod}
              elapsedMinutes={parsedCookedMins}
              onOpenFullLab={() => {
                const targetId =
                  upgradeExpectedId || restaurantBatches[0]?.id || state.selectedTwinBatchId;
                if (targetId) {
                  openBatchTwin(targetId);
                  onOpenTwin(targetId);
                }
              }}
            />
          </motion.div>
        )}

        {/* SUB-PAGE 6: Sent to Hub (Hotels, Marriages & Events -> Zone Hub) */}
        {subPage === 'sendhub' && (
          <motion.div
            key="sub-sendhub"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            className="space-y-4"
          >
            {/* Direct Dispatch Form to Zone Hub */}
            <form
              onSubmit={handleDirectHubDispatch}
              className="editorial-card p-5 sm:p-6 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-[#EAE6DD]">
                <div>
                  <h3 className="font-display text-base md:text-lg font-bold text-[#154334] inline-flex items-center gap-2">
                    <Warehouse className="w-4.5 h-4.5 text-[#139A78]" />
                    <span>Sent to Hub · Direct Kitchen, Marriage & Event Dispatch</span>
                  </h3>
                  <p className="text-xs text-[#52525B] mt-0.5">
                    Alerts{' '}
                    <strong className="text-[#154334]">{activeHub?.name ?? 'Zone Hub'}</strong>
                    {hubDistance ? ` (${hubDistance.distanceKm} km · ~${hubDistance.minutes}m)` : ''}{' '}
                    immediately for cold-chain intake and area pool sorting.
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-1 p-1 bg-[#F3EFE6] rounded-lg">
                  {(
                    [
                      ['hotel', 'Hotel / Kitchen'],
                      ['marriage', 'Marriage Hall'],
                      ['event', 'Event / Function'],
                    ] as const
                  ).map(([kind, label]) => (
                    <button
                      key={kind}
                      type="button"
                      onClick={() => setSourceKind(kind)}
                      className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                        (sourceKind === 'restaurant' ? 'hotel' : sourceKind) === kind
                          ? 'bg-white text-[#154334] shadow-xs'
                          : 'text-[#52525B] hover:text-[#154334]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#52525B] mb-1">
                    Venue / Hotel / Function Name
                  </label>
                  <input
                    type="text"
                    value={sourceEventName}
                    onChange={(e) => setSourceEventName(e.target.value)}
                    placeholder={
                      sourceKind === 'marriage'
                        ? 'e.g., Sri Vasavi Kalyana Mantapa'
                        : sourceKind === 'event'
                          ? 'e.g., Jayanagar Cultural Utsav'
                          : activeRest?.name ?? 'Hotel Kitchen'
                    }
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38]"
                  />
                </div>

                <div className="lg:col-span-2">
                  <label className="block text-xs font-semibold text-[#52525B] mb-1">
                    Dishes / Menu Summary
                  </label>
                  <input
                    type="text"
                    required
                    value={hubEventDish}
                    onChange={(e) => setHubEventDish(e.target.value)}
                    className="w-full min-h-[40px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs text-[#2A2F38]"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#52525B] mb-1">
                      Servings
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={600}
                      required
                      value={hubEventServings}
                      onChange={(e) => setHubEventServings(e.target.value)}
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-xs tabular-nums text-[#2A2F38]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#52525B] mb-1">
                      Cooked (m)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      required
                      value={hubEventCookedMin}
                      onChange={(e) => setHubEventCookedMin(e.target.value)}
                      className="w-full min-h-[40px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-xs tabular-nums text-[#2A2F38]"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={hubEventDiet}
                    onChange={(e) => setHubEventDiet(e.target.value as DietType)}
                    aria-label="Hub batch diet"
                    className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
                  >
                    <option value="veg">{localizeDiet('veg', state.language)}</option>
                    <option value="non-veg">{localizeDiet('non-veg', state.language)}</option>
                    <option value="mixed">{localizeDiet('mixed', state.language)}</option>
                  </select>

                  <select
                    value={hubTransportMode}
                    onChange={(e) =>
                      setHubTransportMode(e.target.value as 'driver' | 'self-drop')
                    }
                    aria-label="Transport to hub"
                    className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
                  >
                    <option value="driver">Request Annapurna Pickup Driver</option>
                    <option value="self-drop">Venue Van Self-Drop to Hub</option>
                  </select>
                </div>

                <button
                  type="submit"
                  className="min-h-[40px] px-4 py-2 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Notify &amp; Send to {activeHub?.name ?? 'Hub'}</span>
                </button>
              </div>
            </form>

            {/* Quick-Send existing batches to Hub */}
            {readyToSendHubBatches.length > 0 && (
              <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-2.5">
                <div className="text-xs font-semibold text-[#52525B] pb-2 border-b border-[#EAE6DD]">
                  Ready Kitchen Batches — Route to Hub ({readyToSendHubBatches.length})
                </div>
                <div className="divide-y divide-[#EAE6DD]">
                  {readyToSendHubBatches.map((b) => (
                    <div
                      key={`ready-hub-${b.id}`}
                      className="py-2.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-bold text-[#154334]">{b.id}</span> ·{' '}
                        <strong className="text-[#2A2F38]">{b.dishSummary}</strong>{' '}
                        <span className="font-mono text-[#139A78] font-semibold">
                          ({b.confirmedServings - b.allocatedServings} free)
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          sendBatchToHub({
                            batchId: b.id,
                            sourceKind: sourceKind ?? 'restaurant',
                            transportMode: hubTransportMode,
                          })
                        }
                        className="min-h-[32px] px-3 py-1 rounded-lg bg-[#EFF7F4] hover:bg-[#DCECE5] border border-[#C6E6DA] text-[#154334] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer whitespace-nowrap"
                      >
                        <span>Send to Hub</span>
                        <ArrowRight className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Sent to Hub Ledger */}
            <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-3">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EAE6DD]">
                <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
                  <Warehouse className="w-4.5 h-4.5 text-[#139A78]" />
                  <span>Sent to Hub ({sentToHubBatches.length})</span>
                </h3>
                <span className="text-xs font-mono text-[#6B7280] tabular-nums">
                  {activeHub?.name}
                </span>
              </div>

              {sentToHubBatches.length === 0 ? (
                <p className="py-8 text-center text-xs text-[#6B7280]">
                  No batches dispatched to {activeHub?.name ?? 'Zone Hub'} yet. Use the form above or send an active kitchen batch directly to Hub.
                </p>
              ) : (
                <div className="divide-y divide-[#EAE6DD]">
                  {sentToHubBatches.map((b) => {
                    const sp = evaluateBatchSpoilage(b, referenceTimeMs);
                    const hubJob = state.deliveries.find(
                      (j) =>
                        j.batchId === b.id &&
                        j.status !== 'Cancelled' &&
                        j.stops.some((s) => s.kind === 'dropoff-hub'),
                    );
                    const sourceTag =
                      b.sourceKind === 'marriage'
                        ? 'Marriage Hall'
                        : b.sourceKind === 'event'
                          ? 'Event'
                          : b.sourceKind === 'hotel'
                            ? 'Hotel'
                            : 'Kitchen';
                    return (
                      <div
                        key={`sent-${b.id}`}
                        className="py-3 flex flex-wrap items-center justify-between gap-3 text-xs"
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold text-[#154334]">{b.id}</span>
                            <span className="px-1.5 py-0.5 rounded bg-[#FAF8F3] border border-[#EAE6DD] text-[10px] font-semibold text-[#52525B]">
                              {sourceTag}
                            </span>
                            <strong className="text-[#2A2F38]">
                              {b.sourceEventName || b.restaurantName}
                            </strong>
                            <span>— {b.dishSummary}</span>
                          </div>
                          <div className="font-mono text-[#52525B] tabular-nums">
                            <span className="text-[#139A78] font-semibold">
                              {b.confirmedServings} servings
                            </span>{' '}
                            · {localizeStage(b.stage, state.language)}
                            {hubJob ? ` · Driver: ${hubJob.driverName} (${hubJob.status})` : ' · At Hub Intake'}
                            {b.hubRecheck?.decision === 'accepted' ? ' · QC Verified' : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0">
                          <StatusIndicator status={sp.status} compact />
                          <button
                            type="button"
                            onClick={() => setBillBatchId(b.id)}
                            className="font-semibold text-[#154334] hover:underline cursor-pointer"
                          >
                            {t.extras.billQrBtn}
                          </button>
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
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </motion.div>
        )}

        {/* SUB-PAGE 7: My Batches, QR & Custody Ledger */}
        {subPage === 'batches' && (
          <motion.div
            key="sub-batches"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16 }}
            className="editorial-card p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#EAE6DD]">
              <div>
                <h3 className="font-display text-base md:text-lg font-bold text-[#2A2F38]">
                  {t.restaurant.yourKitchenBatches}
                </h3>
                <p className="text-xs text-[#52525B]">
                  {activeRest?.name} · {t.restaurant.scopedHint}
                </p>
              </div>
              <span className="font-mono text-xs font-semibold text-[#154334] tabular-nums">
                {restaurantBatches.length} {t.common.active}
              </span>
            </div>

            {restaurantBatches.length === 0 ? (
              <div className="py-12 text-center space-y-3">
                <p className="text-sm text-[#6B7280]">{t.restaurant.noBatchesYet}</p>
                <button
                  type="button"
                  onClick={() => setSubPage('closing')}
                  className="min-h-[40px] px-4 py-2 rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
                >
                  Open Closing Surplus Form
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#EAE6DD]">
                {restaurantBatches.map((batch) => {
                  const sp = evaluateBatchSpoilage(batch, referenceTimeMs);
                  const servingsCount =
                    batch.stage === 'Expected' ? batch.expectedServings : batch.confirmedServings;
                  const remaining = Math.max(0, batch.confirmedServings - batch.allocatedServings);
                  return (
                    <div
                      key={batch.id}
                      className="py-4 flex flex-col md:flex-row md:items-center justify-between gap-3"
                    >
                      <div className="flex items-start gap-3.5 min-w-0">
                        <QrCodeBox value={batch.id} size={58} label={batch.id} />
                        <div className="min-w-0 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs text-[#6B7280]">
                            <span className="font-mono font-bold text-[#154334]">{batch.id}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-[#2A2F38]">
                              {localizeStage(batch.stage, state.language)}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{localizeDiet(batch.diet, state.language)}</span>
                          </div>
                          <h4 className="font-display font-semibold text-sm text-[#2A2F38]">
                            {batch.restaurantName} — {batch.dishSummary}
                          </h4>
                          <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#52525B] tabular-nums">
                            <StatusIndicator status={sp.status} compact />
                            <span>
                              <strong className="font-mono text-[#154334]">{servingsCount}</strong>{' '}
                              {batch.stage === 'Expected' ? t.common.expected : t.common.servShort}
                              {batch.stage !== 'Expected' && ` (${remaining} ${t.common.free})`}
                            </span>
                            <span aria-hidden="true">·</span>
                            <span>{sp.tempC}°C</span>
                            <span aria-hidden="true">·</span>
                            <span>{t.common.safeLeft} {sp.safeTimeLeftMinutes}m</span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 flex-wrap shrink-0">
                        {batch.stage === 'Expected' && (
                          <button
                            type="button"
                            onClick={() => handleSelectExpectedToConfirm(batch.id)}
                            className="min-h-[36px] px-3 py-1 rounded-lg bg-[#FEF3C7] hover:bg-[#FDE68A] text-[#78350F] text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                          >
                            {t.restaurant.confirmStepB}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setBillBatchId(batch.id)}
                          className="min-h-[36px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Receipt className="w-3.5 h-3.5" />
                          <span>{t.extras.billQrBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setCustodyBatchId(batch.id)}
                          className="min-h-[36px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[#154334] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>{t.extras.custodyAudit}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            openBatchTwin(batch.id);
                            onOpenTwin(batch.id);
                          }}
                          className="min-h-[36px] px-3 py-1 rounded-lg border border-[#139A78] text-[#154334] hover:bg-[#EFF7F4] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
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
          </motion.div>
        )}
      </AnimatePresence>

      <CustodyModal
        batchId={custodyBatchId}
        actorRole="restaurant"
        onClose={() => setCustodyBatchId(null)}
      />

      <BillQrModal
        batchId={billBatchId}
        onClose={() => setBillBatchId(null)}
      />
    </div>
  );
};
