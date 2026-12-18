import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Building2,
  Check,
  ChevronDown,
  Download,
  Droplets,
  GitBranch,
  Home,
  LayoutDashboard,
  Mic,
  Navigation,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  PlusCircle,
  RotateCcw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Truck,
  UtensilsCrossed,
  Warehouse,
  WifiOff,
  X,
} from 'lucide-react';
import type { Language, UserRole } from './types';
import { AnnaSevaProvider, useAnnaSeva } from './store/useAnnaSevaStore';
import { TRANSLATIONS } from './i18n/translations';
import { OverviewLanding } from './components/OverviewLanding';
import { getSampleHistoryRows } from './lib/kitchenForecast';
import { evaluateBatchSpoilage } from './lib/spoilageEngine';
import { selectPoolReadyBatches } from './lib/poolMetrics';
import { solveShelterRoutePlan } from './lib/routePlannerEngine';

const RestaurantModule = lazy(() =>
  import('./components/RestaurantModule').then((m) => ({ default: m.RestaurantModule })),
);
const AreaPoolModule = lazy(() =>
  import('./components/AreaPoolModule').then((m) => ({ default: m.AreaPoolModule })),
);
const BengaluruMapModule = lazy(() =>
  import('./components/BengaluruMapModule').then((m) => ({ default: m.BengaluruMapModule })),
);
const CentresModule = lazy(() =>
  import('./components/CentresModule').then((m) => ({ default: m.CentresModule })),
);
const DriverModule = lazy(() =>
  import('./components/DriverModule').then((m) => ({ default: m.DriverModule })),
);
const HubModule = lazy(() =>
  import('./components/HubModule').then((m) => ({ default: m.HubModule })),
);
const AdminModule = lazy(() =>
  import('./components/AdminModule').then((m) => ({ default: m.AdminModule })),
);
const EventsDonateModule = lazy(() =>
  import('./components/EventsDonateModule').then((m) => ({ default: m.EventsDonateModule })),
);
const KitchenPrepAndVoiceModule = lazy(() =>
  import('./components/KitchenPrepAndVoiceModule').then((m) => ({
    default: m.KitchenPrepAndVoiceModule,
  })),
);
const FoodTwinModal = lazy(() =>
  import('./components/FoodTwinModal').then((m) => ({ default: m.FoodTwinModal })),
);
import {
  DesktopSubNavProvider,
  useDesktopSubNav,
  useDesktopSubNavActions,
} from './context/DesktopSubNavContext';

type PrimaryTab =
  | 'overview'
  | 'workspace'
  | 'prepVoice'
  | 'areaPool'
  | 'mapPool'
  | 'requestPool'
  | 'mapRoutes';

const ROLES: UserRole[] = ['restaurant', 'events', 'centre', 'driver', 'hub', 'admin'];
const ROLE_ICONS: Record<UserRole, typeof UtensilsCrossed> = {
  restaurant: UtensilsCrossed,
  events: Sparkles,
  centre: Building2,
  driver: Truck,
  hub: Warehouse,
  admin: ShieldCheck,
};
const LANGUAGES: { code: Language; label: string }[] = [
  { code: 'en', label: 'EN' },
  { code: 'hi', label: 'हिन्दी' },
  { code: 'kn', label: 'ಕನ್ನಡ' },
];

const ROLE_ALLOWED_TABS: Record<UserRole, PrimaryTab[]> = {
  restaurant: ['overview', 'workspace', 'prepVoice'],
  events: ['overview', 'workspace'],
  centre: ['overview', 'workspace', 'requestPool'],
  driver: ['overview', 'workspace', 'mapRoutes'],
  hub: ['overview', 'workspace', 'mapPool'],
  admin: ['overview', 'workspace', 'areaPool', 'mapPool'],
};

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

const AnnaSevaShell: React.FC = () => {
  const {
    state,
    referenceTimeMs,
    toasts,
    dismissToast,
    setActiveRole,
    setActiveRestaurantId,
    setLanguage,
    openBatchTwin,
    resetDemo,
    startEveningSimulation,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];
  const desktopSubNav = useDesktopSubNav();
  const desktopSubNavActions = useDesktopSubNavActions();

  const [activeTab, setActiveTab] = useState<PrimaryTab>('overview');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [sidebarPortalOpen, setSidebarPortalOpen] = useState<boolean>(false);
  const sidebarPortalRef = useRef<HTMLDivElement>(null);
  const [portalMenuOpen, setPortalMenuOpen] = useState<boolean>(false);
  const portalMenuRef = useRef<HTMLDivElement>(null);
  const [twinModalOpen, setTwinModalOpen] = useState<boolean>(false);
  const [prefillStepAServings, setPrefillStepAServings] = useState<number | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine : true,
  );
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState<boolean>(false);
  const [showInstallGuide, setShowInstallGuide] = useState<boolean>(false);
  const [mapsQuotaExceeded, setMapsQuotaExceeded] = useState<boolean>(false);

  useEffect(() => {
    const onQuotaExceeded = () => setMapsQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', onQuotaExceeded);
    return () => {
      window.removeEventListener('gmp-quota-exceeded', onQuotaExceeded);
    };
  }, []);

  useEffect(() => {
    if (!portalMenuOpen && !sidebarPortalOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      if (portalMenuRef.current && !portalMenuRef.current.contains(e.target as Node)) {
        setPortalMenuOpen(false);
      }
      if (
        sidebarPortalRef.current &&
        !sidebarPortalRef.current.contains(e.target as Node)
      ) {
        setSidebarPortalOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPortalMenuOpen(false);
        setSidebarPortalOpen(false);
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [portalMenuOpen, sidebarPortalOpen]);

  useEffect(() => {
    const standalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as unknown as { standalone?: boolean }).standalone === true;
    setIsStandalone(standalone);

    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsStandalone(true);
      setDeferredPrompt(null);
      setShowInstallGuide(false);
    };

    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      if (outcome === 'accepted') {
        setIsStandalone(true);
        setDeferredPrompt(null);
      }
      return;
    }
    setShowInstallGuide(true);
  };

  const handleOpenTwin = (batchId: string) => {
    openBatchTwin(batchId);
    setTwinModalOpen(true);
  };

  const [showDispatchMap, setShowDispatchMap] = useState(false);
  const handleJumpToMap = (dispatch = false) => {
    setShowDispatchMap(dispatch === true);
    setActiveTab(
      state.activeRole === 'driver'
        ? 'mapRoutes'
        : state.activeRole === 'centre'
          ? 'requestPool'
          : state.activeRole === 'hub' || state.activeRole === 'admin'
            ? 'mapPool'
            : 'workspace',
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleSelectRole = (role: UserRole) => {
    setActiveRole(role);
    setPortalMenuOpen(false);
    setSidebarPortalOpen(false);
    const allowed = ROLE_ALLOWED_TABS[role];
    if (!allowed.includes(activeTab) || activeTab !== 'overview') {
      setActiveTab('workspace');
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleRunEveningSim = () => {
    startEveningSimulation();
    setActiveTab(
      state.activeRole === 'driver'
        ? 'mapRoutes'
        : state.activeRole === 'centre'
          ? 'requestPool'
          : state.activeRole === 'hub' || state.activeRole === 'admin'
            ? 'mapPool'
            : 'workspace',
    );
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const deskLabel = t.tabs.deskByRole[state.activeRole];
  const allowedTabs = ROLE_ALLOWED_TABS[state.activeRole];

  const confirmedPoolServings = useMemo(
    () =>
      state.batches
        .filter(
          (b) =>
            b.areaId === state.activeAreaId &&
            (b.stage === 'Confirmed' ||
              b.stage === 'Matched' ||
              b.stage === 'Picked up' ||
              b.stage === 'At hub'),
        )
        .reduce((s, b) => s + b.confirmedServings, 0),
    [state.batches, state.activeAreaId],
  );

  const activeRoutesCount = useMemo(
    () =>
      state.deliveries.filter((j) => {
        if (j.status === 'Delivered' || j.status === 'Cancelled') return false;
        const rest = state.restaurants.find((r) => r.id === j.restaurantId);
        return rest?.areaId === state.activeAreaId;
      }).length,
    [state.deliveries, state.restaurants, state.activeAreaId],
  );

  const visibleTabEntries = useMemo(() => {
    const catalog: Array<{
      key: PrimaryTab;
      label: string;
      mobileLabel: string;
      Icon: typeof Home;
      badge?: number;
    }> = [
      { key: 'overview', label: t.tabs.home, mobileLabel: t.tabs.home, Icon: Home },
      {
        key: 'workspace',
        label: deskLabel,
        mobileLabel: t.tabs.mobileDesk,
        Icon: LayoutDashboard,
      },
      {
        key: 'prepVoice',
        label: t.extras.tabPrepVoice,
        mobileLabel: t.extras.tabPrepVoice,
        Icon: Mic,
      },
      {
        key: 'areaPool',
        label: t.tabs.areaPool,
        mobileLabel: t.tabs.mobilePool,
        Icon: GitBranch,
      },
      {
        key: 'mapPool',
        label: t.tabs.bengaluruMap,
        mobileLabel: t.tabs.mobileMap,
        Icon: Droplets,
        badge: confirmedPoolServings,
      },
      {
        key: 'requestPool',
        label: t.extras.navRequestPool,
        mobileLabel: t.extras.navRequestPool,
        Icon: PlusCircle,
        badge: confirmedPoolServings,
      },
      {
        key: 'mapRoutes',
        label: t.tabs.routeMap,
        mobileLabel: t.tabs.mobileMap,
        Icon: Navigation,
        badge: activeRoutesCount,
      },
    ];

    return catalog.filter((item) => allowedTabs.includes(item.key));
  }, [allowedTabs, deskLabel, t, confirmedPoolServings, activeRoutesCount]);

  const showSystemControls =
    state.activeRole === 'admin' || state.activeRole === 'hub';

  const unackAlarms = state.alarms.filter((a) => !a.acknowledged).length;

  const safeActiveTab: PrimaryTab = allowedTabs.includes(activeTab)
    ? activeTab
    : 'overview';

  const isMapTab =
    safeActiveTab === 'mapPool' ||
    safeActiveTab === 'requestPool' ||
    safeActiveTab === 'mapRoutes';

  const mapSideTab: 'pool' | 'routes' =
    safeActiveTab === 'mapRoutes' || (safeActiveTab === 'mapPool' && showDispatchMap) ? 'routes' : 'pool';

  const viewKey =
    safeActiveTab === 'workspace'
      ? `workspace-${state.activeRole}`
      : isMapTab
        ? 'bengaluru-map-shell'
        : safeActiveTab;

  const areaRestaurants = useMemo(
    () => state.restaurants.filter((r) => r.areaId === state.activeAreaId),
    [state.restaurants, state.activeAreaId],
  );
  const activeRestaurant =
    areaRestaurants.find((r) => r.id === state.activeRestaurantId) ?? areaRestaurants[0];

  const activePrimaryEntry =
    visibleTabEntries.find((entry) => entry.key === safeActiveTab) ?? visibleTabEntries[0];
  const activeSubNavState = desktopSubNav?.subNav ?? null;
  const activeSubNavItem = activeSubNavState
    ? activeSubNavState.items.find((it) => it.id === activeSubNavState.activeId) ?? null
    : null;

  // Pre-render the active role's Desk sub-tabs in the sidebar even before clicking into the workspace
  const workspacePreviewSubTabs = useMemo<
    Array<{ id: string; label: string; count?: number }>
  >(() => {
    const restId = activeRestaurant?.id;
    if (state.activeRole === 'restaurant') {
      const restBatches = restId
        ? state.batches.filter(
            (b) => b.restaurantId === restId && b.stage !== 'Expired',
          )
        : [];
      const expectedCount = restId
        ? state.batches.filter(
            (b) => b.restaurantId === restId && b.stage === 'Expected',
          ).length
        : 0;
      const sentToHubCount = restBatches.filter(
        (b) =>
          b.directToHub ||
          b.stage === 'At hub' ||
          state.deliveries.some(
            (j) =>
              j.batchId === b.id &&
              j.routeMode === 'via-hub' &&
              j.status !== 'Cancelled',
          ),
      ).length;
      return [
        { id: 'preclose', label: 'Pre-Close Notice', count: expectedCount },
        { id: 'closing', label: 'Closing Surplus Form' },
        { id: 'scan', label: 'Photo & POS Bill' },
        { id: 'twin3d', label: '3D Quality Check' },
        { id: 'batches', label: 'My Batches & QR', count: restBatches.length },
        { id: 'sendhub', label: 'Sent to Hub', count: sentToHubCount },
      ];
    }

    if (state.activeRole === 'events') {
      const eventCount = state.batches.filter(
        (b) =>
          b.areaId === state.activeAreaId &&
          b.stage !== 'Expired' &&
          b.stage !== 'Cancelled' &&
          (b.sourceKind === 'marriage' || b.sourceKind === 'event' || Boolean(b.directToHub)),
      ).length;
      return [
        { id: 'donate', label: 'Donate Marriage / Event Food' },
        { id: 'active', label: 'Event & Hub Dispatches', count: eventCount },
      ];
    }

    if (state.activeRole === 'centre') {
      const nearbyCount = state.batches.filter(
        (b) =>
          b.areaId === state.activeAreaId &&
          (b.stage === 'Confirmed' || b.stage === 'At hub' || b.stage === 'Matched') &&
          b.confirmedServings - b.allocatedServings > 0,
      ).length;
      const deliveriesCount = state.deliveries.filter(
        (j) =>
          j.status !== 'Cancelled' &&
          state.centres.some((c) => c.id === j.centreId && c.areaId === state.activeAreaId),
      ).length;
      return [
        { id: 'request', label: 'Request Meals Form' },
        { id: 'nearby', label: 'Nearby Surplus', count: nearbyCount },
        { id: 'deliveries', label: 'Incoming & Receipts', count: deliveriesCount },
        { id: 'assistant', label: 'Delivery GPS Assistant' },
        { id: 'facility', label: 'Facility Settings' },
      ];
    }

    if (state.activeRole === 'driver') {
      const alertsCount = state.deliveries.filter(
        (j) => j.status === 'Awaiting Driver',
      ).length;
      const activeDriverRoutes = state.deliveries.filter(
        (j) =>
          j.status === 'Accepted' ||
          j.status === 'Picked Up' ||
          j.status === 'Out for Delivery' ||
          j.status === 'At Hub',
      ).length;
      return [
        { id: 'alerts', label: 'Pickup Alerts', count: alertsCount },
        { id: 'routes', label: 'Routes & QR', count: activeDriverRoutes },
      ];
    }

    if (state.activeRole === 'hub') {
      const areaBatches = state.batches.filter((b) => b.areaId === state.activeAreaId);
      const incomingCount = areaBatches.filter((b) => {
        if (
          b.stage === 'At hub' ||
          b.stage === 'Delivered' ||
          b.stage === 'Expired' ||
          b.stage === 'Cancelled'
        ) {
          return false;
        }
        return (
          Boolean(b.directToHub) ||
          state.deliveries.some(
            (j) =>
              j.batchId === b.id &&
              j.routeMode === 'via-hub' &&
              j.leg === 1 &&
              j.status !== 'Cancelled',
          )
        );
      }).length;
      const qcCount = areaBatches.filter(
        (b) => b.stage === 'At hub' && !b.hubRecheck,
      ).length;
      const poolCount = areaBatches.filter(
        (b) => b.stage === 'At hub' && b.hubRecheck?.decision === 'accepted',
      ).length;
      return [
        { id: 'incoming', label: 'Incoming Alerts', count: incomingCount },
        { id: 'qc', label: 'Safety Inspection Form', count: qcCount },
        { id: 'pool', label: 'Verified Hub Stock', count: poolCount },
      ];
    }

    const unmetCount = state.requests.filter(
      (r) => r.status !== 'Delivered' && r.servingsAllocated < r.servingsNeeded,
    ).length;
    return [
      { id: 'brain', label: 'Allocation Brain', count: unmetCount },
      { id: 'overview', label: 'KPIs & Safety Alarms', count: unackAlarms },
      { id: 'planner', label: 'Route Planner', count: unmetCount },
      { id: 'override', label: 'Manual Override Form' },
      { id: 'matches', label: 'Matching Decisions', count: state.matches.length },
      { id: 'audit', label: 'Batch History & Logs', count: state.logs.length },
      {
        id: 'registry',
        label: 'Verified Registry',
        count: state.restaurants.length + state.centres.length + state.drivers.length,
      },
    ];
  }, [
    activeRestaurant?.id,
    state.activeRole,
    state.activeAreaId,
    state.batches,
    state.deliveries,
    state.centres,
    state.requests,
    state.matches.length,
    state.logs.length,
    state.restaurants.length,
    state.drivers.length,
    unackAlarms,
  ]);

  const prepVoicePreviewSubTabs = useMemo<
    Array<{ id: string; label: string; count?: number }>
  >(() => {
    const restId = activeRestaurant?.id ?? 'R-01';
    const rawHistory = state.kitchenHistory?.[restId] ?? [];
    const historyCount =
      rawHistory.length >= 14 ? rawHistory.length : getSampleHistoryRows().length;
    const voiceTurns = state.intakeMessages?.length ?? 0;
    return [
      { id: 'voice', label: 'Voice & Chat Log', count: voiceTurns },
      { id: 'forecast', label: 'Prep & Surplus Forecast' },
      { id: 'today', label: "Today's Plan" },
      { id: 'analytics', label: 'Trends & Accuracy' },
      { id: 'history', label: 'History CSV & Logs', count: historyCount },
    ];
  }, [activeRestaurant?.id, state.kitchenHistory, state.intakeMessages?.length]);

  const areaPoolPreviewSubTabs = useMemo<
    Array<{ id: string; label: string; count?: number }>
  >(() => {
    const areaBatches = state.batches.filter((b) => b.areaId === state.activeAreaId);
    const areaRequests = state.requests.filter((r) => r.areaId === state.activeAreaId);
    const poolReadyCount = selectPoolReadyBatches(
      areaBatches.map((batch) => ({
        batch,
        spoilage: evaluateBatchSpoilage(batch, referenceTimeMs),
      })),
    ).length;
    const openRequestsCount = areaRequests.filter(
      (r) => r.servingsNeeded - r.servingsAllocated > 0 && r.status !== 'Delivered',
    ).length;
    const plannedRoutesCount = solveShelterRoutePlan({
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
    }).summary.routesCount;
    return [
      { id: 'pool', label: 'Pool Stock', count: poolReadyCount },
      { id: 'planner', label: 'Route Planner', count: plannedRoutesCount },
      { id: 'allocate', label: 'Direct Allocate', count: openRequestsCount },
    ];
  }, [
    state.batches,
    state.requests,
    state.restaurants,
    state.centres,
    state.hubs,
    state.drivers,
    state.deliveries,
    state.activeAreaId,
    referenceTimeMs,
  ]);

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#FBF9F5] text-[#2A2F38] pb-20 md:pb-0 overflow-x-clip">
      {/* DESKTOP SIDEBAR SLIDER (md+ only; mobile keeps existing top + bottom bars) */}
      <aside
        aria-label="Desktop workspace sidebar"
        className={`hidden md:flex flex-col justify-between shrink-0 bg-[#F4F2EC] border-r border-[#E6E2D8] md:sticky md:top-0 md:h-screen z-30 transition-[width] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] ${
          sidebarCollapsed ? 'w-[68px]' : 'w-[258px]'
        }`}
      >
        <div className="flex flex-col min-h-0 flex-1">
          {/* Sidebar Brand + Side-Slider Collapse Toggle */}
          <div className="px-3.5 pt-2.5 pb-2 flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => {
                setActiveTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              title={t.appName}
              className="font-display text-base font-bold tracking-tight text-[#17231D] whitespace-nowrap flex items-center gap-2.5 min-w-0 cursor-pointer"
            >
              <span className="w-7 h-7 rounded-lg bg-white border border-[#DED9CC] text-[#154334] flex items-center justify-center shrink-0">
                <UtensilsCrossed className="w-3.5 h-3.5" />
              </span>
              {!sidebarCollapsed && <span className="truncate">{t.appName}</span>}
            </button>

            <button
              type="button"
              onClick={() => setSidebarCollapsed((c) => !c)}
              aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="w-7 h-7 rounded-lg border border-transparent hover:border-[#DED9CC] hover:bg-white/80 text-[#525E58] hover:text-[#17231D] flex items-center justify-center shrink-0 transition-colors cursor-pointer"
            >
              {sidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
          </div>

          {/* Portal & Kitchen Switcher Card */}
          {!sidebarCollapsed && (
            <div ref={sidebarPortalRef} className="relative px-3 pb-2">
              {(() => {
                const ActiveRoleIcon = ROLE_ICONS[state.activeRole];
                const primaryLabel =
                  state.activeRole === 'restaurant' && activeRestaurant
                    ? activeRestaurant.name
                    : t.roles[state.activeRole];
                const secondaryLabel =
                  state.activeRole === 'restaurant' && activeRestaurant
                    ? `${activeRestaurant.neighbourhood} · ${t.roles.restaurant}`
                    : t.tabs.deskByRole[state.activeRole];

                return (
                  <button
                    type="button"
                    onClick={() => setSidebarPortalOpen((prev) => !prev)}
                    aria-expanded={sidebarPortalOpen}
                    aria-haspopup="menu"
                    className={`w-full px-2.5 py-1.5 rounded-xl border text-left transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                      sidebarPortalOpen
                        ? 'bg-white border-[#139A78]/40 shadow-xs'
                        : 'bg-[#FBF9F5] hover:bg-white border-[#E2DDD2]'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <span className="w-7 h-7 rounded-lg bg-[#F4F2EC] border border-[#E2DDD2] text-[#154334] flex items-center justify-center shrink-0">
                        <ActiveRoleIcon className="w-3.5 h-3.5" />
                      </span>
                      <span className="min-w-0">
                        <span className="block text-[13px] font-semibold text-[#17231D] truncate leading-snug">
                          {primaryLabel}
                        </span>
                        <span className="block text-[11px] text-[#66756D] truncate leading-snug">
                          {secondaryLabel}
                        </span>
                      </span>
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[#525E58] shrink-0 transition-transform duration-200 ${
                        sidebarPortalOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                );
              })()}

              <AnimatePresence>
                {sidebarPortalOpen && (
                  <motion.div
                    role="menu"
                    aria-label={t.nav.rolesTitle}
                    initial={{ opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                    className="absolute left-3 right-3 top-full mt-1 rounded-xl bg-white border border-[#E2DDD2] shadow-[0_14px_30px_-10px_rgba(23,35,29,0.2)] p-1.5 z-50 max-h-[68vh] overflow-y-auto"
                  >
                    <div className="px-2 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#6B7280]">
                      {t.nav.rolesTitle}
                    </div>
                    <div className="space-y-0.5">
                      {ROLES.map((role) => {
                        const isRoleActive = state.activeRole === role;
                        const RoleIcon = ROLE_ICONS[role];
                        return (
                          <button
                            key={role}
                            type="button"
                            role="menuitemradio"
                            aria-checked={isRoleActive}
                            onClick={() => handleSelectRole(role)}
                            className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                              isRoleActive
                                ? 'bg-[#EFF7F4] text-[#154334]'
                                : 'text-[#2A2F38] hover:bg-[#F7F4EC]'
                            }`}
                          >
                            <span className="flex items-center gap-2 min-w-0">
                              <RoleIcon className="w-3.5 h-3.5 text-[#139A78] shrink-0" />
                              <span className="text-xs font-semibold truncate">
                                {t.roles[role]}
                              </span>
                            </span>
                            {isRoleActive && (
                              <Check className="w-3.5 h-3.5 text-[#139A78] shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>

                    {state.activeRole === 'restaurant' && areaRestaurants.length > 0 && (
                      <div className="mt-1.5 pt-1.5 border-t border-[#EFEAE0]">
                        <div className="px-2 pt-0.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#6B7280]">
                          {t.landing.kitchens}
                        </div>
                        <div className="space-y-0.5">
                          {areaRestaurants.map((rest) => {
                            const isRestActive = activeRestaurant?.id === rest.id;
                            return (
                              <button
                                key={rest.id}
                                type="button"
                                onClick={() => {
                                  setActiveRestaurantId(rest.id);
                                  setSidebarPortalOpen(false);
                                }}
                                className={`w-full px-2 py-1.5 rounded-lg flex items-center justify-between gap-2 text-left transition-colors cursor-pointer ${
                                  isRestActive
                                    ? 'bg-[#F4F2EC] text-[#17231D] font-semibold'
                                    : 'text-[#4C5D54] hover:bg-[#F7F4EC]'
                                }`}
                              >
                                <span className="min-w-0">
                                  <span className="block text-xs truncate">{rest.name}</span>
                                  <span className="block text-[10px] text-[#6B7280] truncate">
                                    {rest.neighbourhood}
                                  </span>
                                </span>
                                {isRestActive && (
                                  <Check className="w-3.5 h-3.5 text-[#C85332] shrink-0" />
                                )}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          )}

          {/* Primary Navigation + Indented Sub-Tabs Tree */}
          <nav
            aria-label="Desktop workspace navigation"
            className="flex-1 overflow-y-auto px-2.5 py-0.5 space-y-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {visibleTabEntries.map(({ key, label, Icon, badge }) => {
              const isActive = safeActiveTab === key;
              const liveSubItems =
                isActive && activeSubNavState !== null && activeSubNavState.items.length > 0
                  ? activeSubNavState.items
                  : null;
              const previewSubItems =
                key === 'workspace'
                  ? workspacePreviewSubTabs
                  : key === 'prepVoice'
                    ? prepVoicePreviewSubTabs
                    : key === 'areaPool'
                      ? areaPoolPreviewSubTabs
                      : null;
              const nestedItems = !sidebarCollapsed
                ? (liveSubItems ?? previewSubItems)
                : null;
              const showNestedSubTabs = Boolean(nestedItems && nestedItems.length > 0);

              return (
                <div key={key}>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab(key);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    title={sidebarCollapsed ? label : undefined}
                    className={`w-full px-2.5 py-1.5 rounded-lg text-[13px] flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                      sidebarCollapsed ? 'justify-center px-0' : ''
                    } ${
                      isActive
                        ? 'bg-[#EAE6DC]/75 text-[#17231D] font-semibold'
                        : 'text-[#4C5D54] hover:text-[#17231D] hover:bg-[#EAE6DC]/40 font-medium'
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          isActive ? 'text-[#17231D]' : 'text-[#66756D]'
                        }`}
                      />
                      {!sidebarCollapsed && <span className="truncate">{label}</span>}
                    </span>
                    {!sidebarCollapsed && typeof badge === 'number' && (
                      <span className="font-mono text-[11px] tabular-nums font-semibold text-[#C85332] shrink-0">
                        {badge}
                      </span>
                    )}
                  </button>

                  {showNestedSubTabs && nestedItems && (
                    <div
                      aria-label={
                        (isActive && activeSubNavState?.ariaLabel) ||
                        (key === 'prepVoice'
                          ? 'Prep and voice sections'
                          : key === 'areaPool'
                            ? 'Area pool sections'
                            : 'Workspace sections')
                      }
                      className="ml-4 pl-2.5 border-l border-[#DAD5C8] mt-0.5 mb-1 space-y-0"
                    >
                      {nestedItems.map((item) => {
                        const isSubActive = Boolean(
                          isActive &&
                            activeSubNavState &&
                            item.id === activeSubNavState.activeId,
                        );
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                              if (isActive && activeSubNavState) {
                                activeSubNavState.onChange(item.id);
                              } else {
                                desktopSubNavActions?.requestSubNavJump(item.id);
                                setActiveTab(key);
                                window.scrollTo({ top: 0, behavior: 'smooth' });
                              }
                            }}
                            aria-current={isSubActive ? 'page' : undefined}
                            className={`w-full px-2 py-[3px] rounded-md text-left text-[12px] leading-tight flex items-center gap-1.5 transition-colors cursor-pointer ${
                              isSubActive
                                ? 'text-[#17231D] font-semibold'
                                : 'text-[#525E58] hover:text-[#17231D] hover:bg-[#EAE6DC]/35 font-normal'
                            }`}
                          >
                            <span
                              className={`w-1.5 h-1.5 rounded-full shrink-0 transition-opacity ${
                                isSubActive ? 'bg-[#C85332] opacity-100' : 'opacity-0'
                              }`}
                              aria-hidden="true"
                            />
                            <span className="truncate">
                              {item.label}
                              {typeof item.count === 'number' && (
                                <span className="font-mono text-[10.5px] tabular-nums text-[#66756D] ml-1">
                                  ({item.count})
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Sidebar Footer: Language Switcher + Install / Reset */}
        <div className="border-t border-[#E6E2D8] px-3 py-2 space-y-1.5">
          {!sidebarCollapsed ? (
            <div className="flex items-center gap-1.5 text-xs px-1">
              {LANGUAGES.map((lang, idx) => (
                <React.Fragment key={lang.code}>
                  {idx > 0 && (
                    <span className="text-[#C7C1B5]" aria-hidden="true">
                      /
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => setLanguage(lang.code)}
                    className={`px-1 py-0.5 rounded transition-colors cursor-pointer whitespace-nowrap ${
                      state.language === lang.code
                        ? 'font-bold text-[#17231D]'
                        : 'text-[#66756D] hover:text-[#17231D]'
                    }`}
                  >
                    {lang.label}
                  </button>
                </React.Fragment>
              ))}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                const idx = LANGUAGES.findIndex((l) => l.code === state.language);
                setLanguage(LANGUAGES[(idx + 1) % LANGUAGES.length].code);
              }}
              title="Switch language"
              className="w-full py-1.5 rounded-lg border border-[#E2DDD2] bg-[#FBF9F5] text-[11px] font-bold text-[#17231D] cursor-pointer"
            >
              {state.language.toUpperCase()}
            </button>
          )}

          {!sidebarCollapsed ? (
            <div className="flex items-center gap-2">
              {!isStandalone && (
                <button
                  type="button"
                  onClick={handleInstallClick}
                  className="flex-1 min-h-[28px] px-2 py-1 rounded-lg hover:bg-[#EAE6DC]/60 text-[12px] font-medium text-[#4C5D54] hover:text-[#17231D] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 shrink-0" />
                  <span>{t.extras.installApp}</span>
                </button>
              )}
              <button
                type="button"
                onClick={resetDemo}
                className="flex-1 min-h-[28px] px-2 py-1 rounded-lg hover:bg-[#EAE6DC]/60 text-[12px] font-medium text-[#4C5D54] hover:text-[#17231D] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5 shrink-0" />
                <span>{t.common.resetDemo}</span>
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={resetDemo}
              title={t.common.resetDemo}
              className="w-full min-h-[34px] rounded-lg hover:bg-[#EAE6DC]/60 text-[#4C5D54] hover:text-[#17231D] flex items-center justify-center cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          )}
        </div>
      </aside>

      {/* Main Content Shell (Mobile keeps sticky header + bottom nav untouched) */}
      <div className="flex-1 min-w-0 flex flex-col">
        {mapsQuotaExceeded && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
            <span>
              Google Maps Platform quota reached. If you are the app owner, visit{' '}
              <a
                href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
                target="_blank"
                rel="noopener noreferrer"
                className="underline font-semibold text-amber-950 hover:text-amber-800"
              >
                maps developer site
              </a>{' '}
              for instructions to update your account.
            </span>
          </div>
        )}

        {/* Desktop Breadcrumb & Quick Actions Header */}
        <div className="hidden md:flex items-center justify-between gap-4 px-4 sm:px-6 py-2.5 border-b border-[#EAE6DD] bg-[#FBF9F5]/95 backdrop-blur-sm sticky top-0 z-20">
          <div className="min-w-0">
            <h1 className="font-display text-base lg:text-lg font-bold text-[#17231D] truncate">
              {activePrimaryEntry?.label}
              {activeSubNavItem && (
                <span className="text-[#4C5D54] font-semibold">
                  {' / '}
                  {activeSubNavItem.label}
                </span>
              )}
            </h1>
            <p className="text-xs text-[#66756D] truncate">
              {t.roleHome.roleHeroSubtitle[state.activeRole]}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {showSystemControls && (
              <div className="flex items-center gap-2 text-xs text-[#4C5D54]">
                <span className="font-mono tabular-nums">
                  {t.nav.pool}{' '}
                  <strong className="text-[#154334]">{confirmedPoolServings}</strong>
                </span>
                {unackAlarms > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => handleSelectRole('admin')}
                      className="font-semibold text-[#B91C1C] underline cursor-pointer"
                    >
                      {unackAlarms}{' '}
                      {unackAlarms > 1 ? t.nav.alarms : t.nav.alarm}
                    </button>
                  </>
                )}
              </div>
            )}

            {(showSystemControls || !state.demoStarted) && (
              <button
                type="button"
                onClick={handleRunEveningSim}
                className="min-h-[34px] px-3.5 py-1.5 rounded-xl bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>{t.common.startDemo}</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile Header (Unchanged for mobile screens) */}
        <header className="md:hidden sticky top-0 z-30 bg-[#FBF9F5]/95 backdrop-blur-md border-b border-[#EFEAE0]">
          <div className="w-full px-4 sm:px-6 lg:px-8 h-14 flex items-center justify-between gap-2 sm:gap-4">
          {/* Left Group: Brand Wordmark + Anchored Slide-Down Portal Selector */}
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                setActiveTab('overview');
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="font-display text-[15px] sm:text-lg font-bold tracking-tight text-[#17231D] whitespace-nowrap shrink-0 flex items-center gap-2 cursor-pointer"
            >
              <span className="w-7 h-7 rounded-lg bg-[#EFF7F4] border border-[#139A78]/30 text-[#139A78] flex items-center justify-center shrink-0">
                <UtensilsCrossed className="w-3.5 h-3.5" />
              </span>
              <span>{t.appName}</span>
            </button>

            <span
              aria-hidden="true"
              className="h-5 w-px bg-[#E2DDD2] shrink-0"
            />

            {/* Slide-Down Portal Selector */}
            <div ref={portalMenuRef} className="sm:relative flex items-center min-w-0 shrink">
              {(() => {
                const ActiveRoleIcon = ROLE_ICONS[state.activeRole];
                return (
                  <button
                    type="button"
                    onClick={() => setPortalMenuOpen((prev) => !prev)}
                    aria-expanded={portalMenuOpen}
                    aria-haspopup="menu"
                    aria-label={`${t.nav.rolesTitle}: ${t.roles[state.activeRole]}`}
                    className={`min-h-[34px] sm:min-h-[36px] px-2.5 sm:px-3 py-1 rounded-xl border transition-colors inline-flex items-center gap-1.5 sm:gap-2 max-w-[155px] sm:max-w-none min-w-0 cursor-pointer ${
                      portalMenuOpen
                        ? 'bg-white border-[#139A78]/40 shadow-xs text-[#154334]'
                        : 'bg-[#F3EFE6] hover:bg-[#ECE6D9] border-[#EAE6DD] text-[#154334]'
                    }`}
                  >
                    <span className="w-5 h-5 rounded-md bg-white border border-[#EAE6DD] text-[#139A78] flex items-center justify-center shrink-0">
                      <ActiveRoleIcon className="w-3 h-3" />
                    </span>
                    <span className="text-xs sm:text-[13px] font-semibold truncate">
                      {t.roles[state.activeRole]}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 text-[#4C5D54] shrink-0 transition-transform duration-200 ${
                        portalMenuOpen ? 'rotate-180' : ''
                      }`}
                    />
                  </button>
                );
              })()}

              <AnimatePresence>
                {portalMenuOpen && (
                  <motion.div
                    role="menu"
                    aria-label={t.nav.rolesTitle}
                    initial={{ opacity: 0, y: -10, scaleY: 0.94 }}
                    animate={{ opacity: 1, y: 0, scaleY: 1 }}
                    exit={{ opacity: 0, y: -8, scaleY: 0.95 }}
                    transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
                    style={{ transformOrigin: 'top left' }}
                    className="absolute left-3 right-3 top-full mt-1.5 sm:left-0 sm:right-auto sm:top-full sm:mt-2 sm:w-[310px] rounded-2xl bg-white border border-[#EAE6DD] shadow-[0_14px_34px_-10px_rgba(21,67,52,0.18)] p-1.5 z-50"
                  >
                  <div className="px-2.5 pt-1 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#6B7280]">
                    {t.nav.rolesTitle}
                  </div>
                  <div className="space-y-0.5">
                    {ROLES.map((role) => {
                      const isRoleActive = state.activeRole === role;
                      const RoleIcon = ROLE_ICONS[role];
                      return (
                        <button
                          key={role}
                          type="button"
                          role="menuitemradio"
                          aria-checked={isRoleActive}
                          onClick={() => handleSelectRole(role)}
                          className={`w-full px-2.5 py-2 rounded-xl flex items-center justify-between gap-2.5 text-left transition-colors cursor-pointer ${
                            isRoleActive
                              ? 'bg-[#EFF7F4] text-[#154334]'
                              : 'text-[#2A2F38] hover:bg-[#F7F4EC]'
                          }`}
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <span
                              className={`w-7 h-7 rounded-lg border flex items-center justify-center shrink-0 ${
                                isRoleActive
                                  ? 'bg-white border-[#139A78]/30 text-[#139A78]'
                                  : 'bg-[#FAF7F0] border-[#EAE6DD] text-[#4C5D54]'
                              }`}
                            >
                              <RoleIcon className="w-3.5 h-3.5" />
                            </span>
                            <span className="min-w-0">
                              <span className="block text-[13px] font-semibold leading-tight truncate">
                                {t.roles[role]}
                              </span>
                              <span className="block text-[11px] text-[#6B7280] leading-tight truncate mt-0.5">
                                {t.tabs.deskByRole[role]}
                              </span>
                            </span>
                          </span>
                          {isRoleActive && (
                            <Check className="w-4 h-4 text-[#139A78] shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>

          {/* Zone 3: Language + Primary CTA */}
          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0 min-w-0">
            <div className="hidden sm:flex items-center rounded-lg border border-[#EAE6DD] bg-[#F5F1E9] p-0.5 shrink-0">
              {LANGUAGES.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => setLanguage(lang.code)}
                  className={`min-h-[26px] sm:min-h-[28px] px-1.5 sm:px-2 rounded-md text-[10px] sm:text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    state.language === lang.code
                      ? 'bg-white text-[#17231D] shadow-xs'
                      : 'text-[#4C5D54] hover:text-[#17231D]'
                  }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>

            {(showSystemControls || !state.demoStarted) && (
              <button
                type="button"
                onClick={handleRunEveningSim}
                className="inline-flex min-h-[32px] sm:min-h-[36px] px-2.5 sm:px-4 py-1 sm:py-1.5 rounded-xl bg-[#EA6C53] hover:bg-[#D85840] text-white text-[11px] sm:text-xs font-semibold items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
              >
                <Play className="w-3 h-3 sm:w-3.5 sm:h-3.5 fill-current" />
                <span>{t.common.startDemo}</span>
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Mobile Secondary Utility Bar (Unchanged for mobile screens) */}
      <div className="md:hidden w-full bg-[#FBF9F5] border-b border-[#EFEAE0]">
        <div className="w-full px-4 sm:px-6 lg:px-8 min-h-[44px] flex flex-wrap items-center justify-between gap-2">

          <nav
            aria-label="Workspace navigation"
            className="hidden md:flex items-center justify-center gap-5 lg:gap-7"
          >
            {visibleTabEntries.map(({ key, label, Icon, badge }) => {
              const isActive = safeActiveTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`relative py-2.5 text-[13px] font-medium inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isActive
                      ? 'text-[#EA6C53] font-semibold'
                      : 'text-[#4C5D54] hover:text-[#154334]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{label}</span>
                  {typeof badge === 'number' && (
                    <span className="font-mono text-[10px] tabular-nums font-bold text-[#EA6C53]">
                      {badge}
                    </span>
                  )}
                  {isActive && (
                    <motion.span
                      layoutId="activeSubNavUnderline"
                      transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                      className="absolute left-0 right-0 -bottom-[1px] h-0.5 bg-[#EA6C53] rounded-full"
                    />
                  )}
                </button>
              );
            })}
          </nav>

          <div className="flex items-center gap-2 text-[11px] sm:text-xs text-[#4C5D54] w-full md:w-auto justify-between md:justify-end py-1.5 md:py-0">
            <div className="flex sm:hidden items-center rounded-lg border border-[#EAE6DD] bg-[#F5F1E9] p-0.5 shrink-0">
              {LANGUAGES.map((lang) => (
                <button
                  key={lang.code}
                  type="button"
                  onClick={() => setLanguage(lang.code)}
                  className={`min-h-[24px] px-1.5 rounded-md text-[10px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    state.language === lang.code
                      ? 'bg-white text-[#17231D] shadow-xs'
                      : 'text-[#4C5D54] hover:text-[#17231D]'
                  }`}
                >
                  {lang.label}
                </button>
              ))}
            </div>

            {showSystemControls && (
              <div className="hidden sm:flex items-center gap-2 mr-auto md:mr-0">
                <span className="font-mono tabular-nums">
                  {t.nav.pool}{' '}
                  <strong className="text-[#154334]">{confirmedPoolServings}</strong>
                </span>
                {unackAlarms > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => handleSelectRole('admin')}
                      className="font-semibold text-[#B91C1C] underline cursor-pointer"
                    >
                      {unackAlarms}{' '}
                      {unackAlarms > 1 ? t.nav.alarms : t.nav.alarm}
                    </button>
                  </>
                )}
              </div>
            )}

            <div className="flex items-center gap-1.5">
              {!isStandalone && (
                <button
                  type="button"
                  onClick={handleInstallClick}
                  className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[#DCECE5] bg-[#EFF7F4] hover:bg-[#DCECE5] text-[11px] sm:text-xs font-semibold text-[#139A78] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3 h-3" />
                  <span>{t.extras.installApp}</span>
                </button>
              )}

              <button
                type="button"
                onClick={resetDemo}
                className="min-h-[30px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#F3EFE6] text-[11px] sm:text-xs font-medium text-[#4C5D54] inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3 h-3" />
                <span>{t.common.resetDemo}</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main Content */}
      <main
        className={`flex-1 w-full px-3 sm:px-5 lg:px-6 ${
          safeActiveTab === 'overview' ? 'pt-0 pb-4' : 'pt-4 md:pt-5 pb-6 md:pb-8'
        } space-y-4`}
      >

        {!isOnline && (
          <div
            className={`rounded-lg bg-[#FFFBEB] border border-[#F59E0B]/40 px-3.5 py-2 flex items-center gap-2 text-xs font-medium text-[#92400E] ${
              safeActiveTab === 'overview' ? 'mt-4 md:mt-5' : ''
            }`}
          >
            <WifiOff className="w-4 h-4 shrink-0" />
            <span>{t.extras.offlineBanner}</span>
          </div>
        )}

        {/* Fluid Animated View Switching */}
        <AnimatePresence mode="wait">
          <motion.div
            key={viewKey}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -4 }}
            transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
          >
            <Suspense
              fallback={
                <div className="min-h-[320px] flex items-center justify-center text-xs font-medium text-[#6B7280]">
                  Loading workspace...
                </div>
              }
            >
              {safeActiveTab === 'overview' && (
                <OverviewLanding
                  onSelectRole={handleSelectRole}
                  onOpenTab={(tab) => {
                    if (allowedTabs.includes(tab)) {
                      setActiveTab(tab);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }
                  }}
                  onOpenBatchTwin={handleOpenTwin}
                  onRunEveningSim={handleRunEveningSim}
                />
              )}

              {safeActiveTab === 'prepVoice' && (
                <KitchenPrepAndVoiceModule
                  onPrefillStepA={(serv) => {
                    setPrefillStepAServings(serv);
                    setActiveTab('workspace');
                    window.scrollTo({ top: 0, behavior: 'smooth' });
                  }}
                />
              )}

              {safeActiveTab === 'areaPool' && (
                <AreaPoolModule
                  onOpenTwin={handleOpenTwin}
                  onOpenMap={handleJumpToMap}
                />
              )}

              {isMapTab && (
                <BengaluruMapModule
                  onOpenTwin={handleOpenTwin}
                  externalSideTab={mapSideTab}
                  prioritizeRequestForm={safeActiveTab === 'requestPool'}
                />
              )}

              {safeActiveTab === 'workspace' && (
                <>
                  {state.activeRole === 'restaurant' && (
                    <RestaurantModule
                      onOpenTwin={handleOpenTwin}
                      prefillStepAServings={prefillStepAServings}
                      onConsumePrefill={() => setPrefillStepAServings(null)}
                    />
                  )}
                  {state.activeRole === 'events' && (
                    <EventsDonateModule onOpenTwin={handleOpenTwin} />
                  )}
                  {state.activeRole === 'centre' && (
                    <CentresModule onOpenTwin={handleOpenTwin} />
                  )}
                  {state.activeRole === 'driver' && (
                    <DriverModule onOpenTwin={handleOpenTwin} />
                  )}
                  {state.activeRole === 'hub' && (
                    <HubModule onOpenTwin={handleOpenTwin} />
                  )}
                  {state.activeRole === 'admin' && (
                    <AdminModule
                      onOpenTwin={handleOpenTwin}
                      onJumpToMap={handleJumpToMap}
                    />
                  )}
                </>
              )}
            </Suspense>
          </motion.div>
        </AnimatePresence>
      </main>

      {/* Warm Editorial Footer */}
      <footer className="hidden md:block bg-[#FFFFFF] border-t border-[#EFEAE0] text-[#4C5D54] mt-4">
        <div className="w-full px-4 sm:px-6 py-7 grid grid-cols-12 gap-8">
          <div className="col-span-6 space-y-2.5">
            <div className="font-display text-base font-bold text-[#17231D] flex items-center gap-2">
              <span className="w-6 h-6 rounded-md bg-[#EFF7F4] border border-[#139A78]/30 text-[#139A78] flex items-center justify-center">
                <UtensilsCrossed className="w-3.5 h-3.5" />
              </span>
              <span>{t.appName}</span>
            </div>
            <p className="text-xs text-[#6B7280] max-w-md leading-relaxed">
              {t.tagline}
            </p>
          </div>

          <div className="col-span-3 space-y-2">
            <div className="text-xs font-bold text-[#17231D]">
              {t.nav.rolesTitle}
            </div>
            <div className="flex flex-col items-start gap-1.5 text-xs">
              {ROLES.map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => handleSelectRole(r)}
                  className="hover:text-[#EA6C53] transition-colors cursor-pointer"
                >
                  {t.roles[r]}
                </button>
              ))}
            </div>
          </div>

          <div className="col-span-3 space-y-2">
            <div className="text-xs font-bold text-[#17231D]">
              {t.nav.modulesTitle}
            </div>
            <div className="flex flex-col items-start gap-1.5 text-xs">
              {visibleTabEntries
                .filter((entry) => entry.key !== 'overview')
                .map(({ key, label }) => (
                  <button
                    key={`foot-${key}`}
                    type="button"
                    onClick={() => {
                      setActiveTab(key);
                      window.scrollTo({ top: 0, behavior: 'smooth' });
                    }}
                    className="hover:text-[#154334] transition-colors cursor-pointer"
                  >
                    {label}
                  </button>
                ))}
            </div>
          </div>
        </div>
      </footer>
      </div>

      {/* Mobile Bottom Thumb-Zone Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 bg-white border-t border-[#EAE6DD] flex items-stretch justify-start overflow-x-auto h-15 shadow-[0_-4px_16px_-8px_rgba(23,35,29,0.1)]"
      >
        {visibleTabEntries.map(({ key, mobileLabel, Icon }) => {
          const isActive = safeActiveTab === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setActiveTab(key);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className={`relative flex-1 min-w-[72px] shrink-0 flex flex-col items-center justify-center gap-0.5 text-[10px] font-semibold transition-colors ${
                isActive ? 'text-[#EA6C53]' : 'text-[#6B7280]'
              }`}
            >
              {isActive && (
                <span className="absolute top-0 w-8 h-0.5 bg-[#EA6C53] rounded-full" />
              )}
              <Icon className="w-4.5 h-4.5" />
              <span className="truncate max-w-[72px] px-0.5">{mobileLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Non-Blocking Toast Notifications */}
      <AnimatePresence>
        {toasts.length > 0 && (
          <div
            aria-live="polite"
            className="fixed bottom-16 md:bottom-5 right-4 z-50 flex flex-col gap-2 w-[calc(100vw-2rem)] max-w-sm pointer-events-none"
          >
            {toasts.map((toast) => (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, y: 12, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 8, scale: 0.97 }}
                transition={{ duration: 0.18 }}
                className={`pointer-events-auto rounded-xl p-3 shadow-lg border flex items-start justify-between gap-3 ${
                  toast.tone === 'danger'
                    ? 'bg-[#B91C1C] text-white border-[#991B1B]'
                    : toast.tone === 'warning'
                      ? 'bg-[#FFFBEB] text-[#92400E] border-[#F59E0B]/40'
                      : toast.tone === 'success'
                        ? 'bg-[#154334] text-white border-[#154334]'
                        : 'bg-white text-[#2A2F38] border-[#EAE6DD]'
                }`}
              >
                <div className="text-xs space-y-0.5">
                  <div className="font-bold">{toast.title}</div>
                  <div className="opacity-90">{toast.message}</div>
                </div>
                <button
                  type="button"
                  onClick={() => dismissToast(toast.id)}
                  className="p-1 rounded-md hover:bg-black/10 shrink-0"
                  aria-label="Dismiss notification"
                >
                  <X className="w-4 h-4" />
                </button>
              </motion.div>
            ))}
          </div>
        )}
      </AnimatePresence>

      {/* Contextual Full 3D Quality Inspector Lab Modal */}
      {twinModalOpen && (
        <Suspense fallback={null}>
          <FoodTwinModal open={twinModalOpen} onClose={() => setTwinModalOpen(false)} />
        </Suspense>
      )}

      {/* PWA Install Guide Modal */}
      {showInstallGuide && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={t.extras.installGuideTitle}
        >
          <div className="w-full max-w-sm bg-[#FBF9F5] border border-[#EAE6DD] rounded-2xl p-5 shadow-xl space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-display text-base font-bold text-[#154334]">
                <Smartphone className="w-4.5 h-4.5 text-[#139A78]" />
                <span>{t.extras.installGuideTitle}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowInstallGuide(false)}
                className="w-8 h-8 rounded-lg border border-[#EAE6DD] bg-white flex items-center justify-center text-[#4C5D54] cursor-pointer"
                aria-label={t.extras.closeBtn}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-xs text-[#4C5D54] leading-relaxed bg-white border border-[#EAE6DD] rounded-xl p-3">
              {t.extras.installGuideBody}
            </p>
            <button
              type="button"
              onClick={() => setShowInstallGuide(false)}
              className="w-full min-h-[38px] rounded-xl bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold cursor-pointer"
            >
              {t.extras.closeBtn}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

export default function App() {
  return (
    <AnnaSevaProvider>
      <DesktopSubNavProvider>
        <AnnaSevaShell />
      </DesktopSubNavProvider>
    </AnnaSevaProvider>
  );
}
