import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  Camera,
  CheckCircle2,
  ExternalLink,
  ImagePlus,
  MapPin,
  Play,
  QrCode,
  Receipt,
  ShieldCheck,
  Thermometer,
  X,
} from 'lucide-react';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import { TRANSLATIONS, localizeJobStatus } from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { decodeQrFromImageFile, decodeQrFromVideoElement } from '../lib/billQrEngine';
import {
  formatResponseCountdown,
  partitionDriverJobs,
  type DriverRouteBucket,
} from '../lib/driverDispatch';
import { StatusIndicator } from './StatusIndicator';
import { QrCodeBox } from './QrCodeBox';
import { CustodyModal } from './CustodyModal';
import { BillQrModal } from './BillQrModal';
import { SubPageBar } from './SubPageBar';

interface DriverModuleProps {
  onOpenTwin?: (batchId: string) => void;
}

type DriverSubPage = 'alerts' | 'routes';

export const DriverModule: React.FC<DriverModuleProps> = () => {
  const {
    state,
    referenceTimeMs,
    driverAcceptJob,
    driverDeclineJob,
    driverScanQrAndAdvance,
    simulateDriverTimeout,
    shareDriverLocation,
    triggerPickupDispatchDemo,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];

  const [selectedDriverId, setSelectedDriverId] = useState<string>('__ALL__');
  const [subPage, setSubPage] = useState<DriverSubPage>(() => {
    if (state.deliveries.some((j) => j.status === 'Awaiting Driver')) return 'alerts';
    if (
      state.deliveries.some(
        (j) =>
          j.status === 'Accepted' ||
          j.status === 'Picked Up' ||
          j.status === 'Out for Delivery',
      )
    ) {
      return 'routes';
    }
    return 'alerts';
  });
  const [routeBucket, setRouteBucket] = useState<DriverRouteBucket>('active');
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [qrInputMap, setQrInputMap] = useState<Record<string, string>>({});
  const [scanErrorMap, setScanErrorMap] = useState<Record<string, string>>({});
  const [tempMap, setTempMap] = useState<Record<string, string>>({});
  const [noteMap, setNoteMap] = useState<Record<string, string>>({});
  const [photoMap, setPhotoMap] = useState<Record<string, string>>({});
  const [custodyTarget, setCustodyTarget] = useState<{ batchId: string; jobId: string } | null>(null);
  const [billTarget, setBillTarget] = useState<{ batchId: string; jobId: string } | null>(null);
  const [cameraJobId, setCameraJobId] = useState<string | null>(null);
  const [cameraMsg, setCameraMsg] = useState<string>('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const stopCamera = () => {
    if (scanTimerRef.current !== null) {
      window.clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraJobId(null);
  };

  useEffect(() => {
    return () => stopCamera();
  }, []);

  const isAllDrivers = selectedDriverId === '__ALL__';
  const activeDriver =
    state.drivers.find((d) => d.id === selectedDriverId) ?? state.drivers[0];

  const allQueueJobs = useMemo(
    () => state.deliveries.filter((job) => job.status !== 'Cancelled'),
    [state.deliveries],
  );

  const partitioned = useMemo(
    () => partitionDriverJobs(state.deliveries, selectedDriverId),
    [state.deliveries, selectedDriverId],
  );

  const effectiveRouteBucket: DriverRouteBucket =
    routeBucket === 'active' &&
    partitioned.active.length === 0 &&
    partitioned.hubhold.length > 0
      ? 'hubhold'
      : routeBucket;

  const visibleRouteJobs =
    effectiveRouteBucket === 'active'
      ? partitioned.active
      : effectiveRouteBucket === 'hubhold'
        ? partitioned.hubhold
        : partitioned.completed;

  const handleLoadNewPickups = () => {
    triggerPickupDispatchDemo(isAllDrivers ? undefined : activeDriver?.id);
    setSelectedDriverId('__ALL__');
    setSubPage('alerts');
  };

  const handleScanStop = (
    jobId: string,
    expectedBatchId: string,
    overrideCode?: string,
  ) => {
    const code = overrideCode ?? (qrInputMap[jobId] ?? expectedBatchId);
    const rawTemp = tempMap[jobId]?.trim();
    const measuredTempC = rawTemp ? Number(rawTemp) : undefined;
    const evidence = {
      measuredTempC: Number.isFinite(measuredTempC) ? measuredTempC : undefined,
      handoffNotes: noteMap[jobId]?.trim() || undefined,
      photoDataUrl: photoMap[jobId] || undefined,
    };

    const res = driverScanQrAndAdvance(jobId, code, evidence);
    if (!res.ok) {
      setScanErrorMap((prev) => ({
        ...prev,
        [jobId]: res.error ?? 'QR verification failed.',
      }));
    } else {
      setScanErrorMap((prev) => ({ ...prev, [jobId]: '' }));
      setQrInputMap(prev => { const next = {...prev}; delete next[jobId]; return next; });
      setTempMap((prev) => ({ ...prev, [jobId]: '' }));
      setNoteMap((prev) => ({ ...prev, [jobId]: '' }));
      setPhotoMap((prev) => ({ ...prev, [jobId]: '' }));
    }
  };

  const handleShareGps = () => {
    if (!activeDriver) return;
    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          shareDriverLocation(activeDriver.id, {
            lat: Number(pos.coords.latitude.toFixed(5)),
            lng: Number(pos.coords.longitude.toFixed(5)),
          });
        },
        () => shareDriverLocation(activeDriver.id),
        { timeout: 4000 },
      );
    } else {
      shareDriverLocation(activeDriver.id);
    }
  };

  const startCameraQrScan = async (jobId: string, expectedBatchId: string) => {
    stopCamera();
    setCameraMsg('');
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraMsg('Camera unavailable — upload QR PNG or enter Batch ID below.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
      });
      streamRef.current = stream;
      setCameraJobId(jobId);
      window.setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
      }, 60);

      scanTimerRef.current = window.setInterval(() => {
        const videoEl = videoRef.current;
        const canvasEl = canvasRef.current;
        if (!videoEl || !canvasEl) return;
        const raw = decodeQrFromVideoElement(videoEl, canvasEl);
        if (raw) {
          setQrInputMap((prev) => ({ ...prev, [jobId]: raw }));
          stopCamera();
          handleScanStop(jobId, expectedBatchId, raw);
        }
      }, 280);
    } catch {
      setCameraMsg('Camera permission denied — upload QR PNG or enter Batch ID.');
      stopCamera();
    }
  };

  const handleQrImageFile = async (jobId: string, expectedBatchId: string, file?: File) => {
    if (!file) return;
    setScanErrorMap((prev) => ({ ...prev, [jobId]: '' }));
    try {
      const raw = await decodeQrFromImageFile(file);
      if (!raw) {
        setScanErrorMap((prev) => ({
          ...prev,
          [jobId]: 'No QR code detected in the selected image.',
        }));
        return;
      }
      setQrInputMap((prev) => ({ ...prev, [jobId]: raw }));
      handleScanStop(jobId, expectedBatchId, raw);
    } catch {
      setScanErrorMap((prev) => ({
        ...prev,
        [jobId]: 'Could not scan QR from image — enter Batch ID manually.',
      }));
    }
  };

  const handleEvidencePhotoUpload = (jobId: string, file?: File) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setPhotoMap((prev) => ({ ...prev, [jobId]: reader.result as string }));
      }
    };
    reader.readAsDataURL(file);
  };

  const navItems: {
    id: DriverSubPage;
    label: string;
    count: number;
    accent?: 'green' | 'amber';
    icon: React.ReactNode;
  }[] = [
    {
      id: 'alerts',
      label: 'Pickup Alerts',
      count: partitioned.alerts.length,
      accent: partitioned.alerts.length > 0 ? 'amber' : 'green',
      icon: <BellRing className="w-3.5 h-3.5" />,
    },
    {
      id: 'routes',
      label: 'Routes & QR',
      count: partitioned.active.length + partitioned.hubhold.length,
      accent: 'green',
      icon: <QrCode className="w-3.5 h-3.5" />,
    },
  ];

  return (
    <div className="space-y-4">
      {/* Crisp Volunteer Header + 2-Tab Navigation (Matches Hub Desk) */}
      <div className="editorial-card px-4 pt-4 pb-0 md:pb-4 flex flex-col gap-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-[#6B7280]">
              <span className="truncate">
                {t.driver.bannerSub} ·{' '}
                {isAllDrivers
                  ? `${state.drivers.length} Volunteers`
                  : `${activeDriver?.name} (${activeDriver?.vehicle})`}
              </span>
              <button
                type="button"
                onClick={handleShareGps}
                className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
              >
                <MapPin className="w-3 h-3 text-[#139A78]" />
                <span>{t.extras.shareGps}</span>
              </button>
            </div>
            <h2 className="font-display text-lg md:text-xl font-bold text-[#2A2F38] leading-tight truncate">
              {t.driver.heading}
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedDriverId}
              onChange={(e) => setSelectedDriverId(e.target.value)}
              aria-label="Filter volunteer"
              className="min-h-[38px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-semibold text-[#2A2F38]"
            >
              <option value="__ALL__">
                {t.common.all} ({allQueueJobs.length})
              </option>
              {state.drivers.map((d) => {
                const count = allQueueJobs.filter((j) => j.driverId === d.id).length;
                return (
                  <option key={d.id} value={d.id}>
                    {d.name} ({count})
                  </option>
                );
              })}
            </select>

            <button
              type="button"
              onClick={handleLoadNewPickups}
              className="min-h-[38px] px-3 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{t.driver.loadDemo2Btn}</span>
            </button>
          </div>
        </div>

        <SubPageBar
          items={navItems}
          activeId={subPage}
          onChange={setSubPage}
          ariaLabel="Volunteer dispatch sections"
        />
      </div>

      {/* TAB 1: Pickup Alerts */}
      {subPage === 'alerts' && (
        <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 space-y-3">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-[#EAE6DD]">
            <h3 className="font-display text-base font-bold text-[#154334] inline-flex items-center gap-2">
              <BellRing className="w-4.5 h-4.5 text-[#139A78]" />
              <span>Pickup Alerts ({partitioned.alerts.length})</span>
            </h3>
            <span className="text-xs font-mono text-[#6B7280]">
              3:00 response window
            </span>
          </div>

          {partitioned.alerts.length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-[#6B7280]">{t.driver.noPickupsTitle}</p>
              <div className="flex flex-wrap justify-center gap-2">
                <button
                  type="button"
                  onClick={handleLoadNewPickups}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{t.driver.loadDemo2Btn}</span>
                </button>
                {partitioned.active.length + partitioned.hubhold.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setSubPage('routes')}
                    className="min-h-[38px] px-4 py-1.5 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FAF8F3] text-xs font-semibold text-[#154334] cursor-pointer"
                  >
                    Open Routes & QR ({partitioned.active.length + partitioned.hubhold.length})
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="divide-y divide-[#EAE6DD]">
              {partitioned.alerts.map((job) => {
                const batch = state.batches.find((b) => b.id === job.batchId);
                const sp = batch ? evaluateBatchSpoilage(batch, referenceTimeMs) : null;
                return (
                  <div
                    key={job.id}
                    className="py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2 text-[#6B7280] font-mono">
                        <span className="font-bold text-[#154334]">{job.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.batchId}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.driverName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#B91C1C] font-semibold tabular-nums">
                          {t.driver.autoReassignIn}{' '}
                          {formatResponseCountdown(job.responseDeadlineMs, nowMs)}
                        </span>
                      </div>
                      <div className="font-display text-sm sm:text-base font-bold text-[#2A2F38] truncate">
                        {job.restaurantName} → {job.centreName}
                      </div>
                      <div className="flex flex-wrap items-center gap-2.5 text-[#52525B] tabular-nums">
                        <span>
                          <strong className="font-mono text-[#2A2F38]">{job.servings}</strong>{' '}
                          {t.common.servings}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {job.estimatedDistanceKm} km (~{job.estimatedMinutes}m)
                        </span>
                        {sp && <StatusIndicator status={sp.status} compact />}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          driverAcceptJob(job.id);
                          setSubPage('routes');
                        }}
                        className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
                      >
                        {t.driver.accept}
                      </button>
                      <button
                        type="button"
                        onClick={() => driverDeclineJob(job.id)}
                        className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#FEF2F2] text-[#B91C1C] text-xs font-semibold cursor-pointer"
                      >
                        {t.driver.decline}
                      </button>
                      <button
                        type="button"
                        onClick={() => simulateDriverTimeout(job.id)}
                        className="px-2 py-1 text-xs font-medium text-[#6B7280] hover:text-[#2A2F38] cursor-pointer"
                      >
                        {t.driver.simulateTimeout}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Routes & QR (Active / At Hub / Completed) */}
      {subPage === 'routes' && (
        <div className="space-y-4">
          <div className="bg-white border border-[#EAE6DD] rounded-xl px-5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="text-xs font-semibold text-[#154334]">
              Dispatch Queue
            </div>
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#F3EFE6] rounded-lg">
              {(
                [
                  ['active', `Active (${partitioned.active.length})`],
                  ['hubhold', `At Hub (${partitioned.hubhold.length})`],
                  ['completed', `Completed (${partitioned.completed.length})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRouteBucket(key)}
                  className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold cursor-pointer transition-colors whitespace-nowrap ${
                    effectiveRouteBucket === key
                      ? 'bg-white text-[#154334] shadow-xs'
                      : 'text-[#52525B] hover:text-[#154334]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {visibleRouteJobs.length === 0 ? (
            <div className="bg-white border border-[#EAE6DD] rounded-xl p-10 text-center space-y-3">
              <p className="text-sm text-[#6B7280]">
                {effectiveRouteBucket === 'active'
                  ? 'No active routes right now.'
                  : effectiveRouteBucket === 'hubhold'
                    ? 'No batches currently held at the Hub.'
                    : 'No completed deliveries yet.'}
              </p>
              {partitioned.alerts.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSubPage('alerts')}
                  className="min-h-[38px] px-4 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
                >
                  View Pickup Alerts ({partitioned.alerts.length})
                </button>
              )}
            </div>
          ) : effectiveRouteBucket !== 'active' ? (
            <div className="bg-white border border-[#EAE6DD] rounded-xl p-5 divide-y divide-[#EAE6DD]">
              {visibleRouteJobs.map((job) => (
                <div
                  key={job.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div>
                      <span className="font-mono font-bold text-[#154334]">{job.id}</span> ·{' '}
                      <strong className="text-[#2A2F38]">
                        {job.restaurantName} → {job.centreName}
                      </strong>
                    </div>
                    <div className="text-[#52525B] font-mono tabular-nums">
                      {job.batchId} · {job.servings} {t.common.servings} · {job.driverName} ·{' '}
                      {localizeJobStatus(job.status, state.language)}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <button
                      type="button"
                      onClick={() => setBillTarget({ batchId: job.batchId, jobId: job.id })}
                      className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Receipt className="w-3.5 h-3.5 text-[#139A78]" />
                      <span>{t.extras.billQrBtn}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustodyTarget({ batchId: job.batchId, jobId: job.id })}
                      className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    >
                      <ShieldCheck className="w-3.5 h-3.5 text-[#139A78]" />
                      <span>{t.extras.custodyAudit}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            visibleRouteJobs.map((job) => {
              const nextStop = job.stops.find((s) => !s.completed);
              const batch = state.batches.find((b) => b.id === (nextStop?.batchId ?? job.batchId));
              const sp = batch ? evaluateBatchSpoilage(batch, referenceTimeMs) : null;
              const scanErr = scanErrorMap[job.id];
              const etaLeftMin = Math.max(
                1,
                Math.round(job.estimatedMinutes * (1 - job.progress)),
              );
              const osmHref = nextStop
                ? `https://www.openstreetmap.org/?mlat=${nextStop.location.lat}&mlon=${nextStop.location.lng}#map=16/${nextStop.location.lat}/${nextStop.location.lng}`
                : null;

              return (
                <div
                  key={job.id}
                  className="bg-white border border-[#EAE6DD] rounded-xl p-5 sm:p-6 space-y-5"
                >
                  {/* Clean Dispatch Header */}
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-[#EAE6DD]">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#6B7280] font-mono">
                        <span className="font-bold text-[#154334]">{job.id}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.batchId}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.driverName}</span>
                        <span aria-hidden="true">·</span>
                        <span className="text-[#139A78] font-semibold">
                          {localizeJobStatus(job.status, state.language)}
                        </span>
                      </div>
                      <h3 className="font-display text-base sm:text-lg font-bold text-[#2A2F38] truncate">
                        {job.restaurantName} → {job.centreName}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#52525B] tabular-nums">
                        <span>
                          <strong className="font-mono text-[#2A2F38]">{job.servings}</strong>{' '}
                          {t.common.servings}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {job.estimatedDistanceKm} km (~{etaLeftMin}m ETA)
                        </span>
                        {sp && <StatusIndicator status={sp.status} compact />}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-3 shrink-0 text-xs">
                      {osmHref && (
                        <a
                          href={osmHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1"
                        >
                          <ExternalLink className="w-3.5 h-3.5 text-[#139A78]" />
                          <span>OSM</span>
                        </a>
                      )}
                      <button
                        type="button"
                        onClick={() => setBillTarget({ batchId: job.batchId, jobId: job.id })}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Receipt className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.extras.billQrBtn}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setCustodyTarget({ batchId: job.batchId, jobId: job.id })}
                        className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ShieldCheck className="w-3.5 h-3.5 text-[#139A78]" />
                        <span>{t.extras.custodyAudit}</span>
                      </button>
                    </div>
                  </div>

                  {/* Clean Divider Stop Sequence */}
                  <ol className="divide-y divide-[#EAE6DD] text-xs">
                    {job.stops.map((stop, idx) => {
                      const isNext = nextStop?.id === stop.id;
                      return (
                        <li
                          key={stop.id}
                          className="py-2.5 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`font-mono font-bold w-5 h-5 rounded-full flex items-center justify-center shrink-0 text-[11px] ${
                                stop.completed
                                  ? 'bg-[#EFF7F4] text-[#139A78]'
                                  : isNext
                                    ? 'bg-[#154334] text-white'
                                    : 'bg-[#F3EFE6] text-[#6B7280]'
                              }`}
                            >
                              {idx + 1}
                            </span>
                            <span
                              className={`truncate ${
                                isNext
                                  ? 'font-semibold text-[#154334]'
                                  : stop.completed
                                    ? 'text-[#52525B]'
                                    : 'text-[#6B7280]'
                              }`}
                            >
                              {stop.label}
                            </span>
                          </div>
                          <span className="shrink-0 font-mono text-[11px]">
                            {stop.completed ? (
                              <span className="text-[#139A78] inline-flex items-center gap-1">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Done
                              </span>
                            ) : isNext ? (
                              <span className="text-[#154334] font-semibold">Next stop</span>
                            ) : (
                              <span className="text-[#6B7280]">Pending</span>
                            )}
                          </span>
                        </li>
                      );
                    })}
                  </ol>

                  {/* Streamlined QR Handover */}
                  {nextStop && (
                    <div className="pt-4 border-t border-[#EAE6DD] space-y-3">
                      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                        <div className="flex items-center gap-3 shrink-0">
                          <QrCodeBox value={nextStop.batchId} size={56} />
                          <div className="space-y-1 text-xs">
                            <div className="font-semibold text-[#154334]">
                              {nextStop.kind === 'pickup-restaurant'
                                ? 'Pickup Handover QR'
                                : 'Drop Handover QR'}
                            </div>
                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() =>
                                  cameraJobId === job.id
                                    ? stopCamera()
                                    : startCameraQrScan(job.id, nextStop.batchId)
                                }
                                className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <Camera className="w-3.5 h-3.5 text-[#139A78]" />
                                <span>{t.extras.scanCameraQr}</span>
                              </button>
                              <label className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer">
                                <ImagePlus className="w-3.5 h-3.5 text-[#139A78]" />
                                <span>{t.extras.scanImageQr}</span>
                                <input
                                  type="file"
                                  accept="image/*"
                                  className="hidden"
                                  onChange={(e) => {
                                    handleQrImageFile(
                                      job.id,
                                      nextStop.batchId,
                                      e.target.files?.[0],
                                    );
                                    e.target.value = '';
                                  }}
                                />
                              </label>
                            </div>
                          </div>
                        </div>

                        <div className="flex-1 flex flex-wrap sm:flex-nowrap gap-2">
                          <input
                            type="text"
                            value={qrInputMap[job.id] ?? nextStop.batchId}
                            onChange={(e) =>
                              setQrInputMap((prev) => ({
                                ...prev,
                                [job.id]: e.target.value,
                              }))
                            }
                            aria-label="Batch QR code"
                            placeholder={`${nextStop.batchId} or AS1...`}
                            className="flex-1 min-w-[140px] min-h-[40px] px-3 py-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] font-mono text-xs text-[#2A2F38]"
                          />
                          <button
                            type="button"
                            onClick={() => handleScanStop(job.id, nextStop.batchId)}
                            className="min-h-[40px] px-4 py-2 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold whitespace-nowrap cursor-pointer"
                          >
                            {nextStop.kind === 'pickup-restaurant'
                              ? t.driver.confirmPickup
                              : t.driver.confirmDrop}
                          </button>
                        </div>
                      </div>

                      {cameraJobId === job.id && (
                        <div className="relative rounded-lg overflow-hidden border border-[#154334] bg-black max-w-xs">
                          <video
                            ref={videoRef}
                            muted
                            playsInline
                            className="w-full h-36 object-cover"
                          />
                          <canvas ref={canvasRef} className="hidden" />
                          <button
                            type="button"
                            onClick={stopCamera}
                            aria-label="Close QR scanner"
                            className="absolute top-1.5 right-1.5 w-7 h-7 rounded-md bg-black/70 text-white flex items-center justify-center cursor-pointer"
                          >
                            <X className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      {cameraMsg && (
                        <p className="text-xs text-[#B45309] font-medium">{cameraMsg}</p>
                      )}

                      {scanErr && (
                        <p className="text-xs font-semibold text-[#B91C1C]">{scanErr}</p>
                      )}

                      <details className="text-xs text-[#52525B]">
                        <summary className="cursor-pointer font-medium hover:text-[#154334]">
                          Add optional temperature, note, or photo proof
                        </summary>
                        <div className="mt-3 grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                          <div className="relative">
                            <Thermometer className="w-3.5 h-3.5 text-[#6B7280] absolute left-2.5 top-3" />
                            <input
                              type="number"
                              step="0.5"
                              value={tempMap[job.id] ?? ''}
                              onChange={(e) =>
                                setTempMap((prev) => ({
                                  ...prev,
                                  [job.id]: e.target.value,
                                }))
                              }
                              placeholder={t.extras.handoffTemp}
                              className="w-full min-h-[38px] pl-7 pr-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs font-mono"
                            />
                          </div>
                          <input
                            type="text"
                            value={noteMap[job.id] ?? ''}
                            onChange={(e) =>
                              setNoteMap((prev) => ({
                                ...prev,
                                [job.id]: e.target.value,
                              }))
                            }
                            placeholder={t.extras.handoffNotes}
                            className="w-full min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] text-xs"
                          />
                          <div className="flex items-center gap-2">
                            <label className="min-h-[38px] px-3 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-xs font-medium text-[#154334] inline-flex items-center gap-1.5 cursor-pointer">
                              <ImagePlus className="w-3.5 h-3.5 text-[#139A78]" />
                              <span>{t.extras.handoffPhoto}</span>
                              <input
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={(e) => {
                                  handleEvidencePhotoUpload(job.id, e.target.files?.[0]);
                                  e.target.value = '';
                                }}
                              />
                            </label>
                            {photoMap[job.id] && (
                              <img
                                src={photoMap[job.id]}
                                alt="Handover proof"
                                referrerPolicy="no-referrer"
                                className="h-9 w-12 object-cover rounded border border-[#EAE6DD]"
                              />
                            )}
                          </div>
                        </div>
                      </details>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      <CustodyModal
        batchId={custodyTarget?.batchId ?? null}
        jobId={custodyTarget?.jobId ?? null}
        actorRole="driver"
        onClose={() => setCustodyTarget(null)}
      />

      <BillQrModal
        batchId={billTarget?.batchId ?? null}
        jobId={billTarget?.jobId ?? null}
        onClose={() => setBillTarget(null)}
      />
    </div>
  );
};
