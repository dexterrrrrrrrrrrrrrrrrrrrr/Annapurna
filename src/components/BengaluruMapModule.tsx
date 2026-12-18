import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Play,
  Pause,
  RotateCcw,
  Box,
  MapPin,
  Layers,
  Navigation,
  Search,
  Maximize2,
  Crosshair,
  ArrowRight,
  Clock,
  Route as RouteIcon,
  GitMerge,
  X,
  FastForward,
  Droplets,
  UserPlus,
  Building2,
  Compass,
  ExternalLink,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { BENGALURU_AREAS } from '../store/dataAccess';
import { useAnnaSeva } from '../store/useAnnaSevaStore';
import {
  TRANSLATIONS,
  localizeAreaName,
  localizeCentreType,
  localizeDietNeed,
  localizeDriverStatus,
  localizeJobStatus,
  localizeRequestStatus,
  localizeStage,
} from '../i18n/translations';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import { estimateRoadTravel } from '../lib/matchingEngine';
import {
  BASAVANAGUDI_JAYANAGAR_BOUNDS,
  BASAVANAGUDI_JAYANAGAR_CENTER,
  SUBZONE_PRESETS,
  isGoogleMapsQuotaError,
  type SubZoneKey,
} from '../lib/basavanagudiMapZone';
import { StatusIndicator } from './StatusIndicator';
import { MapScooterVignette } from './Illustrations';
import {
  GoogleMapsCorridorViewport,
  type CameraCommand,
  type ComputedRoadRouteSummary,
  type GoogleDiscoveredPlace,
  type GoogleMapStyleId,
  type MapLayerFilters,
  type RoadRouteRequest,
  type SelectedCorridorEntity,
} from './GoogleMapsCorridorViewport';
import type { CentreDietNeed, LatLng } from '../types';

interface BengaluruMapModuleProps {
  onOpenTwin: (batchId: string) => void;
  externalSideTab?: 'pool' | 'inspector' | 'routes';
  prioritizeRequestForm?: boolean;
}

type MapViewMode = 'pool' | 'dispatch';

export const BengaluruMapModule: React.FC<BengaluruMapModuleProps> = ({
  onOpenTwin,
  externalSideTab,
  prioritizeRequestForm = false,
}) => {
  const {
    state,
    referenceTimeMs,
    openBatchTwin,
    runAutoMatching,
    startEveningSimulation,
    togglePauseEveningSimulation,
    setEveningSimSpeed,
    resetEveningSimulation,
    advanceSimClock,
    startHubPoolSimulation,
    togglePauseHubPoolSim,
    submitCustomPoolRequest,
  } = useAnnaSeva();
  const t = TRANSLATIONS[state.language];

  const isCoordinator =
    state.activeRole === 'admin' || state.activeRole === 'hub';
  const isAdminCoordinator = state.activeRole === 'admin';
  const isDriverRole = state.activeRole === 'driver';
  const isCentreRole = state.activeRole === 'centre';

  const [mapViewMode, setMapViewMode] = useState<MapViewMode>(
    isDriverRole ? 'dispatch' : 'pool',
  );
  const [selected, setSelected] = useState<SelectedCorridorEntity>(null);
  const [rightTab, setRightTab] = useState<'pool' | 'inspector' | 'routes'>(
    externalSideTab ?? (isDriverRole ? 'routes' : 'pool'),
  );

  useEffect(() => {
    if (externalSideTab) {
      setRightTab(externalSideTab);
      if (externalSideTab === 'routes') setMapViewMode('dispatch');
      if (externalSideTab === 'pool') setMapViewMode('pool');
      return;
    }
    if (isDriverRole) {
      setMapViewMode('dispatch');
      setRightTab((prev) => (prev === 'pool' ? 'routes' : prev));
    } else if (isCentreRole) {
      setMapViewMode('pool');
      setRightTab((prev) => (prev === 'routes' ? 'pool' : prev));
    }
  }, [externalSideTab, isDriverRole, isCentreRole]);

  const [mapTypeId, setMapTypeId] = useState<GoogleMapStyleId>('roadmap');
  const [activeSubZone, setActiveSubZone] = useState<SubZoneKey>('full');
  const [cameraCommand, setCameraCommand] = useState<CameraCommand | null>(null);
  const cameraNonceRef = useRef<number>(1);

  const [layersOpen, setLayersOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyActiveSurplus, setOnlyActiveSurplus] = useState(false);

  // Google Places API (New) discovery state scoped to Basavanagudi & Jayanagar
  const placesLibRef = useRef<google.maps.PlacesLibrary | null>(null);
  const [placesPanelOpen, setPlacesPanelOpen] = useState(false);
  const [placesQuery, setPlacesQuery] = useState('Restaurants in Gandhi Bazaar');
  const [placesCategory, setPlacesCategory] = useState<
    'restaurant' | 'shelter' | 'temple' | 'banquet'
  >('restaurant');
  const [discoveredPlaces, setDiscoveredPlaces] = useState<GoogleDiscoveredPlace[]>(
    [],
  );
  const [selectedPlaceId, setSelectedPlaceId] = useState<string | null>(null);
  const [placesLoading, setPlacesLoading] = useState(false);
  const [placesError, setPlacesError] = useState('');

  // On-demand Google Routes API road route state
  const [roadRouteRequest, setRoadRouteRequest] =
    useState<RoadRouteRequest | null>(null);
  const [computedRoadRoute, setComputedRoadRoute] =
    useState<ComputedRoadRouteSummary | null>(null);
  const [roadRouteLoading, setRoadRouteLoading] = useState(false);
  const [roadRouteError, setRoadRouteError] = useState('');

  // Interactive Ashram / Individual Request Form state inside Pool Workbench
  const [requesterKind, setRequesterKind] = useState<'ashram' | 'individual'>(
    'ashram',
  );
  const [selectedAshramId, setSelectedAshramId] = useState<string>('C-01');
  const [customRequesterName, setCustomRequesterName] = useState<string>('');
  const [customNeighbourhood, setCustomNeighbourhood] =
    useState<string>('Jayanagar');
  const [requestMealsCount, setRequestMealsCount] = useState<number>(40);
  const [requestDiet, setRequestDiet] = useState<CentreDietNeed>('veg');
  const [filters, setFilters] = useState<MapLayerFilters>({
    restaurants: true,
    hubs: true,
    vriddhashram: true,
    anathashram: true,
    temple: true,
    drivers: true,
    routes: true,
    catchment: false,
  });

  const activeArea = useMemo(
    () =>
      BENGALURU_AREAS.find((a) => a.id === state.activeAreaId) ??
      BENGALURU_AREAS[0],
    [state.activeAreaId],
  );

  const areaRestaurants = useMemo(
    () => state.restaurants.filter((r) => r.areaId === activeArea.id),
    [state.restaurants, activeArea.id],
  );
  const areaHubs = useMemo(
    () => state.hubs.filter((h) => h.areaId === activeArea.id),
    [state.hubs, activeArea.id],
  );
  const areaCentres = useMemo(
    () => state.centres.filter((c) => c.areaId === activeArea.id),
    [state.centres, activeArea.id],
  );

  useEffect(() => {
    const firstAshram = areaCentres.find((c) => c.type !== 'individual');
    if (firstAshram && selectedAshramId !== '__custom__') {
      const stillInArea = areaCentres.some((c) => c.id === selectedAshramId);
      if (!stillInArea) setSelectedAshramId(firstAshram.id);
    }
  }, [areaCentres, selectedAshramId]);

  const areaDrivers = useMemo(
    () => state.drivers.filter((d) => d.areaId === activeArea.id),
    [state.drivers, activeArea.id],
  );
  const areaBatches = useMemo(
    () =>
      state.batches.filter(
        (b) =>
          b.areaId === activeArea.id &&
          b.stage !== 'Expired' &&
          b.stage !== 'Delivered' &&
          b.stage !== 'Cancelled',
      ),
    [state.batches, activeArea.id],
  );
  const areaActiveJobs = useMemo(
    () =>
      state.deliveries.filter((j) => {
        if (j.status === 'Delivered' || j.status === 'Cancelled') return false;
        const rest = state.restaurants.find((r) => r.id === j.restaurantId);
        return rest?.areaId === activeArea.id;
      }),
    [state.deliveries, state.restaurants, activeArea.id],
  );

  const poolStats = useMemo(() => {
    const activeEvaluated = areaBatches
      .map((b) => ({
        batch: b,
        spoilage: evaluateBatchSpoilage(b, referenceTimeMs),
      }))
      .filter(({ spoilage }) => spoilage.status !== 'DO_NOT_SERVE');

    const confirmedPoolNodes = activeEvaluated.filter(
      ({ batch }) =>
        batch.stage === 'Confirmed' || batch.stage === 'Matched',
    );
    const inTransitNodes = activeEvaluated.filter(
      ({ batch }) =>
        batch.stage === 'Picked up' ||
        batch.stage === 'At hub' ||
        batch.stage === 'Out for delivery',
    );
    const expectedNodes = activeEvaluated.filter(
      ({ batch }) => batch.stage === 'Expected',
    );

    const confirmedTotal = confirmedPoolNodes.reduce(
      (s, i) => s + i.batch.confirmedServings,
      0,
    );
    const expectedTotal = expectedNodes.reduce(
      (s, i) => s + i.batch.expectedServings,
      0,
    );
    const allocatedTotal = [...confirmedPoolNodes, ...inTransitNodes].reduce(
      (s, i) => s + i.batch.allocatedServings,
      0,
    );
    const vegConfirmed = confirmedPoolNodes
      .filter((i) => i.batch.diet === 'veg')
      .reduce((s, i) => s + i.batch.confirmedServings, 0);
    const nonVegConfirmed = confirmedPoolNodes
      .filter((i) => i.batch.diet !== 'veg')
      .reduce((s, i) => s + i.batch.confirmedServings, 0);

    const equation =
      confirmedPoolNodes.length > 0
        ? `${confirmedPoolNodes.map((n) => n.batch.confirmedServings).join(' + ')} = ${confirmedTotal}`
        : '0';

    const expiredCount = state.batches.filter(
      (b) => b.areaId === activeArea.id && b.stage === 'Expired',
    ).length;

    const openNeed = state.requests
      .filter((r) => r.areaId === activeArea.id && r.status !== 'Delivered')
      .reduce(
        (s, r) => s + Math.max(0, r.servingsNeeded - r.servingsAllocated),
        0,
      );

    return {
      confirmedPoolNodes,
      inTransitNodes,
      expectedNodes,
      confirmedTotal,
      expectedTotal,
      allocatedTotal,
      vegConfirmed,
      nonVegConfirmed,
      equation,
      expiredCount,
      openNeed,
    };
  }, [areaBatches, referenceTimeMs, state.batches, state.requests, activeArea.id]);

  const flyToLocation = useCallback((loc: LatLng, zoom = 16) => {
    cameraNonceRef.current += 1;
    setCameraCommand({
      kind: 'point',
      center: loc,
      zoom,
      nonce: cameraNonceRef.current,
    });
  }, []);

  const fitZoneBounds = useCallback(() => {
    setActiveSubZone('full');
    cameraNonceRef.current += 1;
    setCameraCommand({
      kind: 'fitAll',
      nonce: cameraNonceRef.current,
    });
  }, []);

  const handleSelectSubZone = useCallback(
    (zone: SubZoneKey) => {
      setActiveSubZone(zone);
      const preset = SUBZONE_PRESETS[zone];
      flyToLocation(preset.center, preset.zoom);
    },
    [flyToLocation],
  );

  // Instant local search across Basavanagudi–Jayanagar entities
  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const results: Array<{
      label: string;
      sub: string;
      entity: SelectedCorridorEntity;
      location: LatLng;
    }> = [];

    areaRestaurants.forEach((r) => {
      if (
        r.name.toLowerCase().includes(q) ||
        r.neighbourhood.toLowerCase().includes(q)
      ) {
        results.push({
          label: r.name,
          sub: `Kitchen · ${r.neighbourhood}`,
          entity: { kind: 'restaurant', id: r.id },
          location: r.location,
        });
      }
    });
    areaCentres.forEach((c) => {
      if (
        c.name.toLowerCase().includes(q) ||
        c.neighbourhood.toLowerCase().includes(q)
      ) {
        results.push({
          label: c.name,
          sub: `${c.type} · ${c.neighbourhood}`,
          entity: { kind: 'centre', id: c.id },
          location: c.location,
        });
      }
    });
    areaDrivers.forEach((d) => {
      if (
        d.name.toLowerCase().includes(q) ||
        d.vehicle.toLowerCase().includes(q)
      ) {
        results.push({
          label: d.name,
          sub: `${d.vehicle} · ${d.status}`,
          entity: { kind: 'driver', id: d.id },
          location: d.location,
        });
      }
    });
    areaBatches.forEach((b) => {
      if (
        b.id.toLowerCase().includes(q) ||
        b.dishSummary.toLowerCase().includes(q)
      ) {
        const rest = areaRestaurants.find((r) => r.id === b.restaurantId);
        if (rest) {
          results.push({
            label: `${b.id} · ${b.dishSummary}`,
            sub: `${rest.name} (${b.confirmedServings || b.expectedServings} serv)`,
            entity: { kind: 'restaurant', id: rest.id },
            location: rest.location,
          });
        }
      }
    });
    return results.slice(0, 6);
  }, [searchQuery, areaRestaurants, areaCentres, areaDrivers, areaBatches]);

  const handleSearchGooglePlaces = useCallback(
    async (rawQuery: string, categoryHint?: 'restaurant' | 'shelter' | 'temple' | 'banquet') => {
      const trimmed = rawQuery.trim();
      if (!trimmed) return;
      const placesLib = placesLibRef.current;
      if (!placesLib) {
        setPlacesError('Google Places library is still loading. Try again in a moment.');
        return;
      }

      setPlacesLoading(true);
      setPlacesError('');
      setPlacesPanelOpen(true);

      const scopedQuery =
        /basavanagudi|jayanagar|gandhi bazaar|vv puram/i.test(trimmed)
          ? trimmed
          : `${trimmed} in Basavanagudi Jayanagar Bengaluru`;

      try {
        const request: google.maps.places.SearchByTextRequest = {
          textQuery: scopedQuery,
          fields: [
            'id',
            'displayName',
            'formattedAddress',
            'location',
            'businessStatus',
            'primaryTypeDisplayName',
            'googleMapsURI',
          ],
          locationRestriction: BASAVANAGUDI_JAYANAGAR_BOUNDS,
          language: 'en',
          region: 'IN',
          maxResultCount: 8,
          ...(categoryHint === 'restaurant' ? { includedType: 'restaurant' } : {}),
          internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
        };

        const { places } = await placesLib.Place.searchByText(request);
        const mapped: GoogleDiscoveredPlace[] = (places ?? [])
          .filter((p) => Boolean(p.location))
          .map((p, idx) => ({
            id: p.id || `gmp-place-${idx}`,
            name: p.displayName || 'Basavanagudi / Jayanagar Place',
            address: p.formattedAddress || 'Basavanagudi – Jayanagar, Bengaluru',
            location: {
              lat: p.location!.lat(),
              lng: p.location!.lng(),
            },
            typeLabel: p.primaryTypeDisplayName || undefined,
            businessStatus: p.businessStatus || undefined,
            googleMapsUri: p.googleMapsURI || undefined,
          }));

        setDiscoveredPlaces(mapped);
        if (mapped.length > 0) {
          setSelected(null);
          setSelectedPlaceId(mapped[0].id);
          flyToLocation(mapped[0].location, 15);
        } else {
          setSelectedPlaceId(null);
          setPlacesError('No places found inside Basavanagudi – Jayanagar for that query.');
        }
      } catch (err: unknown) {
        if (isGoogleMapsQuotaError(err)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
          setPlacesError('Google Maps quota reached for this demo key.');
        } else {
          setPlacesError('Unable to search Google Maps Places right now.');
        }
        setDiscoveredPlaces([]);
      } finally {
        setPlacesLoading(false);
      }
    },
    [flyToLocation],
  );

  const handleRequestRoadRoute = useCallback((req: RoadRouteRequest) => {
    setRoadRouteError('');
    setRoadRouteLoading(true);
    // Keep route identity tied to the actual ordered stop sequence.
    setRoadRouteRequest({...req, key: req.key + ':' + JSON.stringify([req.origin, req.intermediates ?? [], req.destination]) + ':' + Date.now()});
  }, []);

  const handleRoadRouteResult = useCallback(
    (result: ComputedRoadRouteSummary | null, errorMsg?: string) => {
      setRoadRouteLoading(false);
      if (result) {
        setComputedRoadRoute(result);
        setRoadRouteError('');
      } else {
        setComputedRoadRoute(null);
        setRoadRouteError(errorMsg || '');
      }
    },
    [],
  );

  const clearRoadRoute = useCallback(() => {
    setRoadRouteRequest(null);
    setComputedRoadRoute(null);
    setRoadRouteError('');
    setRoadRouteLoading(false);
  }, []);

  const handleSelectEntity = useCallback(
    (
      entity: SelectedCorridorEntity,
      preferredTab?: 'pool' | 'inspector' | 'routes',
    ) => {
      setSelected(entity);
      if (preferredTab) {
        setRightTab(preferredTab);
      }
    },
    [],
  );

  const handlePlacesLibReady = useCallback(
    (lib: google.maps.PlacesLibrary | null) => {
      placesLibRef.current = lib;
    },
    [],
  );

  const toggleFilter = (key: keyof MapLayerFilters) => {
    setFilters((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const activeLayerCount = Object.values(filters).filter(Boolean).length;

  // Detail inspector lookup
  const selectedRestaurant =
    selected?.kind === 'restaurant'
      ? state.restaurants.find((r) => r.id === selected.id)
      : undefined;
  const selectedHub =
    selected?.kind === 'hub'
      ? state.hubs.find((h) => h.id === selected.id)
      : undefined;
  const selectedCentre =
    selected?.kind === 'centre'
      ? state.centres.find((c) => c.id === selected.id)
      : undefined;
  const selectedDriver =
    selected?.kind === 'driver'
      ? state.drivers.find((d) => d.id === selected.id)
      : undefined;

  const currentAreaHub = areaHubs[0];
  const selectedLocation =
    selectedRestaurant?.location ??
    selectedHub?.location ??
    selectedCentre?.location ??
    selectedDriver?.location;

  const travelToHub =
    currentAreaHub && selectedLocation && selected?.kind !== 'hub'
      ? estimateRoadTravel(selectedLocation, currentAreaHub.location)
      : null;

  return (
    <div className="space-y-3.5">
      {/* Unified Slim Google Maps Command Bar */}
      <div className="floating-search-bar p-2.5 md:p-3 flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        {/* Left: Mode Switch + Locked Basavanagudi–Jayanagar Zone + Live Search */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 flex-1 min-w-0">
          {isCoordinator && (
            <div className="flex items-center gap-0.5 p-0.5 bg-[#F3EFE6] rounded-lg border border-[#EAE6DD] shrink-0">
              <button
                type="button"
                onClick={() => {
                  setMapViewMode('pool');
                  setRightTab('pool');
                }}
                className={`min-h-[34px] px-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  mapViewMode === 'pool'
                    ? 'bg-[#154334] text-white shadow-xs'
                    : 'text-[#52525B] hover:text-[#154334]'
                }`}
              >
                <Droplets
                  className={`w-3.5 h-3.5 ${
                    mapViewMode === 'pool' ? 'text-[#84E1C5]' : 'text-[#139A78]'
                  }`}
                />
                <span>{t.map.poolSimMode}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMapViewMode('dispatch');
                  setRightTab('routes');
                }}
                className={`min-h-[34px] px-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1.5 transition-colors cursor-pointer whitespace-nowrap ${
                  mapViewMode === 'dispatch'
                    ? 'bg-[#154334] text-white shadow-xs'
                    : 'text-[#52525B] hover:text-[#154334]'
                }`}
              >
                <RouteIcon
                  className={`w-3.5 h-3.5 ${
                    mapViewMode === 'dispatch' ? 'text-[#84E1C5]' : 'text-[#EA6C53]'
                  }`}
                />
                <span>{t.map.dispatchMode}</span>
              </button>
            </div>
          )}

          {/* Single Operational Corridor Badge */}
          <div className="flex items-center gap-1.5 px-3 min-h-[38px] rounded-lg bg-[#FAF8F3] border border-[#EAE6DD] shrink-0">
            <MapPin className="w-4 h-4 text-[#139A78] shrink-0" />
            <span className="text-xs md:text-sm font-semibold text-[#154334] whitespace-nowrap">
              {localizeAreaName(activeArea.id, activeArea.name, state.language)}
            </span>
          </div>

          {/* Search Kitchens, Centres & Google Maps Places */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (searchResults.length > 0) {
                const top = searchResults[0];
                setSelectedPlaceId(null);
                setSelected(top.entity);
                setRightTab('inspector');
                flyToLocation(top.location, 16);
                setSearchQuery('');
              } else if (searchQuery.trim()) {
                void handleSearchGooglePlaces(searchQuery.trim());
              }
            }}
            className="relative flex-1 max-w-md flex items-center gap-1.5"
          >
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#6B7280] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Basavanagudi & Jayanagar kitchens or places..."
                aria-label="Search Basavanagudi and Jayanagar map"
                className="w-full min-h-[38px] pl-8 pr-8 rounded-lg bg-[#FAF8F3] border border-[#EAE6DD] text-xs md:text-sm text-[#2A2F38] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#139A78]"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#2A2F38] cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}

              {(searchResults.length > 0 || searchQuery.trim().length >= 2) && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-50 bg-white border border-[#EAE6DD] rounded-xl shadow-lg overflow-hidden">
                  {searchResults.map((res, idx) => (
                    <button
                      key={`${res.label}-${idx}`}
                      type="button"
                      onClick={() => {
                        setSelectedPlaceId(null);
                        setSelected(res.entity);
                        setRightTab('inspector');
                        flyToLocation(res.location, 16);
                        setSearchQuery('');
                      }}
                      className="w-full text-left px-3 py-2 hover:bg-[#FAF8F3] border-b border-[#EAE6DD] flex items-center justify-between gap-2 cursor-pointer"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-semibold text-[#2A2F38] truncate">
                          {res.label}
                        </div>
                        <div className="text-[11px] text-[#6B7280] truncate">
                          {res.sub}
                        </div>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 text-[#139A78] shrink-0" />
                    </button>
                  ))}
                  {searchQuery.trim().length >= 2 && (
                    <button
                      type="button"
                      onClick={() => {
                        const q = searchQuery.trim();
                        setPlacesQuery(q);
                        void handleSearchGooglePlaces(q);
                        setSearchQuery('');
                      }}
                      className="w-full text-left px-3 py-2 bg-[#EFF7F4] hover:bg-[#E1F2EC] flex items-center justify-between gap-2 cursor-pointer text-xs font-semibold text-[#154334]"
                    >
                      <span className="truncate">
                        Search “{searchQuery.trim()}” on Google Maps
                      </span>
                      <Compass className="w-3.5 h-3.5 text-[#139A78] shrink-0" />
                    </button>
                  )}
                </div>
              )}
            </div>
          </form>
        </div>

        {/* Right: Start Demo & Coordinator Simulation Controls */}
        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          {!state.eveningSim.running ? (
            <button
              type="button"
              onClick={startEveningSimulation}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer shadow-xs"
            >
              <Play className="w-3.5 h-3.5 fill-current" />
              <span>{t.common.startDemo}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={togglePauseEveningSimulation}
              className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {state.eveningSim.paused ? (
                <Play className="w-3.5 h-3.5 fill-current" />
              ) : (
                <Pause className="w-3.5 h-3.5" />
              )}
              <span>
                {state.eveningSim.paused ? t.common.resumeSim : t.common.pauseSim}
              </span>
            </button>
          )}

          {isCoordinator && (
            <>
              {!state.hubPoolSim?.running ? (
                <button
                  type="button"
                  onClick={() => {
                    setMapViewMode('pool');
                    setRightTab('pool');
                    startHubPoolSimulation();
                  }}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#139A78] hover:bg-[#0F8265] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Droplets className="w-3.5 h-3.5" />
                  <span>{t.map.sim7Kitchens}</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={togglePauseHubPoolSim}
                  className="min-h-[38px] px-3 py-1.5 rounded-lg bg-[#139A78] hover:bg-[#0F8265] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  {state.hubPoolSim.paused ? (
                    <Play className="w-3.5 h-3.5 fill-current" />
                  ) : (
                    <Pause className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {t.map.poolingProgress} {state.hubPoolSim.step}/7 (
                    {state.hubPoolSim.pooledMeals} {t.common.meals})
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => advanceSimClock(30)}
                title={t.map.plus30mAge}
                className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#FEF9EC] hover:bg-[#FDF2D6] border border-[#F0D99C] text-[#B45309] text-xs font-bold inline-flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <FastForward className="w-3.5 h-3.5" />
                <span>{t.map.plus30mAge}</span>
              </button>

              {isAdminCoordinator && (
                <button
                  type="button"
                  onClick={() => runAutoMatching()}
                  className="min-h-[38px] px-2.5 py-1.5 rounded-lg bg-[#EFF7F4] hover:bg-[#DCF1E9] border border-[#C6E6DA] text-[#154334] text-xs font-bold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <GitMerge className="w-3.5 h-3.5 text-[#139A78]" />
                  <span>{t.map.matchPool}</span>
                </button>
              )}

              <div className="flex items-center gap-0.5 p-0.5 bg-[#F3EFE6] rounded-lg border border-[#EAE6DD]">
                {([1, 2, 5] as const).map((spd) => (
                  <button
                    key={spd}
                    type="button"
                    onClick={() => setEveningSimSpeed(spd)}
                    className={`min-h-[30px] px-2 rounded-md text-xs font-mono font-semibold transition-colors cursor-pointer ${
                      state.eveningSim.speed === spd
                        ? 'bg-white text-[#154334] shadow-xs'
                        : 'text-[#6B7280] hover:text-[#2A2F38]'
                    }`}
                  >
                    {spd}x
                  </button>
                ))}
              </div>
            </>
          )}

          <button
            type="button"
            onClick={() => {
              clearRoadRoute();
              resetEveningSimulation();
            }}
            title={t.common.resetDemo}
            className="min-h-[38px] px-2.5 py-1.5 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-xs font-semibold text-[#52525B] inline-flex items-center gap-1 transition-colors cursor-pointer"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Main Spatial Split: Real Google Maps Viewport + Pool & Dispatch Workbench */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 md:gap-5 items-stretch">
        {/* Google Maps Canvas Container with Clean Sub-Header & Uncluttered Overlays */}
        <div className="lg:col-span-8 flex flex-col gap-2">
          {/* Sleek Map Controls Strip (Sub-Zone Focus, Surplus Filter, Map/Satellite/Terrain) */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <div
                role="group"
                aria-label="Corridor sub-zone focus"
                className="bg-[#F3EFE6] border border-[#EAE6DD] rounded-xl p-0.5 flex items-center gap-0.5"
              >
                {(
                  [
                    ['full', 'Full Zone'],
                    ['basavanagudi', 'Basavanagudi'],
                    ['jayanagar', 'Jayanagar'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleSelectSubZone(key)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                      activeSubZone === key
                        ? 'bg-[#154334] text-white shadow-xs'
                        : 'text-[#52525B] hover:text-[#154334]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setOnlyActiveSurplus((v) => !v)}
                className={`min-h-[30px] px-2.5 rounded-xl border text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  onlyActiveSurplus
                    ? 'bg-[#154334] text-white border-[#154334]'
                    : 'bg-white text-[#52525B] border-[#EAE6DD] hover:bg-[#FAF8F3]'
                }`}
              >
                {onlyActiveSurplus ? t.map.activeSurplusOnly : t.map.allKitchens}
              </button>
            </div>

            <div
              role="group"
              aria-label="Google Map view style"
              className="bg-[#F3EFE6] border border-[#EAE6DD] rounded-xl p-0.5 flex items-center gap-0.5"
            >
              {(
                [
                  ['roadmap', 'Map'],
                  ['satellite', 'Satellite'],
                  ['terrain', 'Terrain'],
                ] as const
              ).map(([styleKey, styleLabel]) => (
                <button
                  key={styleKey}
                  type="button"
                  onClick={() => setMapTypeId(styleKey)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                    mapTypeId === styleKey
                      ? 'bg-[#154334] text-white shadow-xs'
                      : 'text-[#52525B] hover:text-[#154334]'
                  }`}
                >
                  {styleLabel}
                </button>
              ))}
            </div>
          </div>

          <div className="relative">
            <div
              data-testid="google-maps-corridor-container"
              className="annaseva-google-map w-full h-[410px] sm:h-[500px] lg:h-[600px] rounded-2xl border border-[#EAE6DD] overflow-hidden shadow-xs"
            >
              <GoogleMapsCorridorViewport
                restaurants={areaRestaurants}
                hubs={areaHubs}
                centres={areaCentres}
                drivers={areaDrivers}
                batches={areaBatches}
                requests={state.requests}
                activeJobs={areaActiveJobs}
                confirmedPoolNodes={poolStats.confirmedPoolNodes}
                expectedPoolNodes={poolStats.expectedNodes}
                confirmedTotal={poolStats.confirmedTotal}
                mapViewMode={mapViewMode}
                mapTypeId={mapTypeId}
                filters={filters}
                onlyActiveSurplus={onlyActiveSurplus}
                selected={selected}
                onSelectEntity={handleSelectEntity}
                discoveredPlaces={discoveredPlaces}
                selectedPlaceId={selectedPlaceId}
                onSelectPlace={setSelectedPlaceId}
                onPrefillPlaceToPool={(place) => {
                  setRequesterKind('individual');
                  setCustomRequesterName(place.name);
                  setCustomNeighbourhood(
                    place.address.split(',')[0] || 'Basavanagudi',
                  );
                  setRightTab('pool');
                }}
                cameraCommand={cameraCommand}
                roadRouteRequest={roadRouteRequest}
                onRequestRoadRoute={handleRequestRoadRoute}
                onRoadRouteResult={handleRoadRouteResult}
                onPlacesLibReady={handlePlacesLibReady}
                referenceTimeMs={referenceTimeMs}
                language={state.language}
                t={t}
              />
            </div>

            {/* Floating Top-Left: Crisp Single-Row Pool / Dispatch Summary */}
            <div className="pointer-events-none absolute top-3 left-3 right-24 sm:right-28 z-20 flex items-center">
              {mapViewMode === 'pool' ? (
                <div className="pointer-events-auto max-w-full bg-white/95 backdrop-blur-sm border border-[#EAE6DD] rounded-xl px-3 py-1.5 shadow-sm flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs">
                  <div className="tabular-nums">
                    <span className="text-[#6B7280] mr-1">{t.nav.pool}:</span>
                    <span className="font-mono font-bold text-[#154334]">
                      {poolStats.equation} {t.common.servShort}
                    </span>
                  </div>
                  <span aria-hidden="true" className="text-[#D8D1C2]">
                    ·
                  </span>
                  <div className="tabular-nums">
                    <span className="font-mono font-bold text-[#C86D0B]">
                      ~{poolStats.expectedTotal} {t.common.expected}
                    </span>
                  </div>
                  <span aria-hidden="true" className="text-[#D8D1C2] hidden sm:inline">
                    ·
                  </span>
                  <div className="tabular-nums hidden sm:block text-[#52525B]">
                    {t.common.veg}{' '}
                    <strong className="font-mono text-[#139A78]">
                      {poolStats.vegConfirmed}
                    </strong>
                    {' / '}
                    {t.common.nonVeg}{' '}
                    <strong className="font-mono text-[#EA6C53]">
                      {poolStats.nonVegConfirmed}
                    </strong>
                  </div>
                  {state.simClockOffsetMinutes > 0 && (
                    <>
                      <span aria-hidden="true" className="text-[#D8D1C2]">
                        ·
                      </span>
                      <span className="font-mono font-semibold text-[#D97706] tabular-nums">
                        +{state.simClockOffsetMinutes}m
                      </span>
                    </>
                  )}
                </div>
              ) : (
                <div className="pointer-events-auto max-w-full bg-white/95 backdrop-blur-sm border border-[#EAE6DD] rounded-xl px-3 py-1.5 shadow-sm flex items-center gap-2.5 text-xs">
                  <div className="tabular-nums">
                    <span className="font-mono font-bold text-[#154334]">
                      {areaRestaurants.length}
                    </span>{' '}
                    <span className="text-[#6B7280]">{t.map.kitchensCount}</span>
                  </div>
                  <span aria-hidden="true" className="text-[#D8D1C2]">
                    ·
                  </span>
                  <div className="tabular-nums">
                    <span className="font-mono font-bold text-[#139A78]">
                      {poolStats.confirmedTotal}
                    </span>{' '}
                    <span className="text-[#6B7280]">{t.map.poolCount}</span>
                  </div>
                  <span aria-hidden="true" className="text-[#D8D1C2]">
                    ·
                  </span>
                  <div className="tabular-nums">
                    <span className="font-mono font-bold text-[#EA6C53]">
                      {poolStats.openNeed}
                    </span>{' '}
                    <span className="text-[#6B7280]">{t.map.needCount}</span>
                  </div>
                  <span aria-hidden="true" className="text-[#D8D1C2] hidden sm:inline">
                    ·
                  </span>
                  <div className="tabular-nums hidden sm:block">
                    <span className="font-mono font-bold text-[#2A2F38]">
                      {areaActiveJobs.length}
                    </span>{' '}
                    <span className="text-[#6B7280]">{t.map.routesCount}</span>
                  </div>
                </div>
              )}
            </div>

            {/* Floating Top-Right: Fit Zone & Layers */}
            <div className="absolute top-3 right-3 z-20 flex items-center gap-1.5">
              <button
                type="button"
                onClick={fitZoneBounds}
                title="Fit Basavanagudi & Jayanagar markers"
                aria-label="Fit zone markers"
                className="w-8 h-8 rounded-xl bg-white/95 backdrop-blur-sm border border-[#EAE6DD] shadow-sm flex items-center justify-center text-[#154334] hover:bg-[#FAF8F3] cursor-pointer"
              >
                <Maximize2 className="w-3.5 h-3.5" />
              </button>

              <div className="relative">
                <button
                  type="button"
                  onClick={() => setLayersOpen((o) => !o)}
                  className={`h-8 px-2.5 rounded-xl border shadow-sm inline-flex items-center gap-1.5 text-[11px] font-semibold transition-colors cursor-pointer ${
                    layersOpen
                      ? 'bg-[#154334] text-white border-[#154334]'
                      : 'bg-white/95 backdrop-blur-sm text-[#2A2F38] border-[#EAE6DD] hover:bg-[#FAF8F3]'
                  }`}
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{t.map.layersBtn}</span>
                  <span className="font-mono text-[10px] opacity-80">
                    {activeLayerCount}/8
                  </span>
                </button>

                {layersOpen && (
                  <div className="absolute right-0 top-full mt-2 w-60 bg-white border border-[#EAE6DD] rounded-xl shadow-lg p-3 space-y-2 z-50">
                    <div className="flex items-center justify-between text-[11px] font-bold text-[#154334] pb-1.5 border-b border-[#EAE6DD]">
                      <span>{t.map.layersLegendTitle}</span>
                      <button
                        type="button"
                        onClick={() => setLayersOpen(false)}
                        aria-label="Close layers menu"
                        className="text-[#6B7280] hover:text-[#2A2F38] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="space-y-1">
                      {(
                        [
                          ['restaurants', t.map.kitchensCount, '#0F766E', ''],
                          ['hubs', t.tabs.areaPool, '#154334', 'H'],
                          [
                            'vriddhashram',
                            localizeCentreType('vriddhashram', state.language),
                            '#0D9488',
                            'V',
                          ],
                          [
                            'anathashram',
                            localizeCentreType('anathashram', state.language),
                            '#DC2626',
                            'A',
                          ],
                          [
                            'temple',
                            localizeCentreType('temple', state.language),
                            '#D97706',
                            'T',
                          ],
                          ['drivers', t.roles.driver, '#EA580C', ''],
                          ['routes', t.map.routesCount, '#2563EB', ''],
                          ['catchment', '1.5 km Hub Radius', '#139A78', ''],
                        ] as const
                      ).map(([key, label, swatch, hint]) => (
                        <button
                          key={key}
                          type="button"
                          onClick={() => toggleFilter(key)}
                          className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg hover:bg-[#FAF8F3] text-left cursor-pointer"
                        >
                          <span className="flex items-center gap-2 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{
                                backgroundColor: filters[key] ? swatch : '#E5E7EB',
                              }}
                            />
                            <span
                              className={`text-xs truncate ${
                                filters[key]
                                  ? 'font-medium text-[#2A2F38]'
                                  : 'text-[#9CA3AF] line-through'
                              }`}
                            >
                              {label}
                            </span>
                          </span>
                          <span className="text-[10px] text-[#6B7280] shrink-0">
                            {hint}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Floating Active Google Road Route Readout (safely clamped within map width) */}
            {(computedRoadRoute || roadRouteLoading || roadRouteError) && (
              <div className="pointer-events-none absolute top-14 left-3 right-3 z-20 flex">
                <div className="pointer-events-auto bg-white/95 backdrop-blur-sm border border-[#1A73E8]/35 rounded-xl px-3 py-1.5 shadow-sm flex items-center gap-2 text-xs max-w-full sm:max-w-md min-w-0">
                  <RouteIcon className="w-3.5 h-3.5 text-[#1A73E8] shrink-0" />
                  {roadRouteLoading ? (
                    <span className="text-[#2A2F38] font-medium truncate">
                      Computing Google road route...
                    </span>
                  ) : computedRoadRoute ? (
                    <span className="text-[#2A2F38] truncate tabular-nums min-w-0 flex-1">
                      <strong className="text-[#1A73E8]">
                        {computedRoadRoute.distanceKm} km · {computedRoadRoute.durationMinutes} min
                      </strong>{' '}
                      · {computedRoadRoute.label}
                    </span>
                  ) : (
                    <span className="text-[#B45309] truncate">{roadRouteError}</span>
                  )}
                  <button
                    type="button"
                    onClick={clearRoadRoute}
                    aria-label="Clear road route"
                    className="text-[#6B7280] hover:text-[#2A2F38] cursor-pointer shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

          {/* Floating Bottom-Left: Ready to Start Demo Prompt OR Live Stepper (kept clear of Google logo bottom-left) */}
          {!state.demoStarted &&
          areaBatches.length === 0 &&
          areaActiveJobs.length === 0 ? (
            <div className="pointer-events-none absolute bottom-8 left-3 right-16 z-20">
              <div className="pointer-events-auto max-w-md bg-white/95 backdrop-blur-sm border border-[#EAE6DD] rounded-xl px-3.5 py-2.5 shadow-sm flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-bold text-[#2A2F38]">
                    {t.map.readyPromptTitle}
                  </div>
                  <div className="text-[11px] text-[#6B7280] truncate">
                    {t.map.readyPromptSub}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={startEveningSimulation}
                  className="min-h-[34px] px-3 py-1 rounded-lg bg-[#EA6C53] hover:bg-[#D85840] text-white text-xs font-bold inline-flex items-center gap-1.5 shrink-0 cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{t.common.startDemo}</span>
                </button>
              </div>
            </div>
          ) : (
            (isCoordinator || state.eveningSim.running) && (
              <div className="pointer-events-none absolute bottom-8 left-3 right-16 z-20">
                <div className="pointer-events-auto max-w-xl bg-white/95 backdrop-blur-sm border border-[#EAE6DD] rounded-xl px-3 py-2 shadow-sm space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono font-bold text-[#154334] tabular-nums shrink-0">
                        {state.eveningSim.clockLabel}
                      </span>
                      <span aria-hidden="true" className="text-[#D8D1C2]">
                        ·
                      </span>
                      <span className="text-[#2A2F38] font-medium truncate">
                        {state.eveningSim.narrative}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] font-bold text-[#139A78] tabular-nums shrink-0">
                      {state.eveningSim.stepIndex}/7
                    </span>
                  </div>
                  <div className="grid grid-cols-7 gap-1">
                    {[1, 2, 3, 4, 5, 6, 7].map((step) => (
                      <div
                        key={step}
                        className={`h-1 rounded-full transition-colors ${
                          step <= state.eveningSim.stepIndex
                            ? 'bg-[#139A78]'
                            : 'bg-[#EAE6DD]'
                        }`}
                      />
                    ))}
                  </div>
                </div>
              </div>
            )
          )}
          </div>
        </div>

        {/* Right-Hand Spatial Pool & Dispatch Workbench */}
        <div className="lg:col-span-4 editorial-card p-3.5 md:p-4 flex flex-col justify-between space-y-3.5">
          <div className="space-y-3.5">
            {/* In-Workbench Switcher: Pool | Inspector | Routes */}
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EAE6DD]">
              <div className="flex items-center gap-0.5 p-0.5 bg-[#F3EFE6] rounded-lg border border-[#EAE6DD]">
                <button
                  type="button"
                  onClick={() => {
                    setRightTab('pool');
                    if (isCoordinator) setMapViewMode('pool');
                  }}
                  className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    rightTab === 'pool'
                      ? 'bg-white text-[#154334] shadow-xs'
                      : 'text-[#6B7280] hover:text-[#2A2F38]'
                  }`}
                >
                  {t.map.tabPool}
                </button>
                <button
                  type="button"
                  onClick={() => setRightTab('inspector')}
                  className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    rightTab === 'inspector'
                      ? 'bg-white text-[#154334] shadow-xs'
                      : 'text-[#6B7280] hover:text-[#2A2F38]'
                  }`}
                >
                  {t.map.tabInspector}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRightTab('routes');
                    if (isCoordinator) setMapViewMode('dispatch');
                  }}
                  className={`min-h-[30px] px-2.5 rounded-md text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap inline-flex items-center gap-1 ${
                    rightTab === 'routes'
                      ? 'bg-white text-[#154334] shadow-xs'
                      : 'text-[#6B7280] hover:text-[#2A2F38]'
                  }`}
                >
                  <span>{t.map.tabRoutes}</span>
                  <span className="font-mono text-[10px] text-[#139A78] tabular-nums">
                    {areaActiveJobs.length}
                  </span>
                </button>
              </div>

              {selectedLocation && rightTab === 'inspector' && (
                <button
                  type="button"
                  onClick={() => flyToLocation(selectedLocation, 16)}
                  title={t.map.focusBtn}
                  className="min-h-[30px] px-2 rounded-lg border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[11px] font-semibold text-[#154334] inline-flex items-center gap-1 cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5 text-[#139A78]" />
                  <span>{t.map.focusBtn}</span>
                </button>
              )}
            </div>

            {/* TAB 1: LIVE HUB POOL DASHBOARD & REQUEST FOOD */}
            {rightTab === 'pool' &&
              (() => {
                const hubPoolDashCard = (
                  <div className="sage-editorial-card p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-[11px] font-medium text-[#154334]">
                          {t.map.liveHubPoolDash}
                        </div>
                        <div className="font-mono text-2xl font-bold text-[#154334] tabular-nums leading-tight mt-0.5">
                          {Math.max(
                            0,
                            poolStats.confirmedTotal - poolStats.allocatedTotal,
                          )}{' '}
                          <span className="text-xs font-sans font-medium text-[#4C5D54]">
                            {t.map.mealsAvailable}
                          </span>
                        </div>
                      </div>
                      <div className="text-right tabular-nums">
                        <div className="font-mono text-xs font-bold text-[#139A78]">
                          {poolStats.confirmedTotal} {t.map.pooledLabel}
                        </div>
                        <div className="font-mono text-[10px] text-[#4C5D54]">
                          {poolStats.allocatedTotal} {t.map.dispatchedLabel}
                        </div>
                      </div>
                    </div>

                    {state.hubPoolSim?.running ? (
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] font-mono text-[#154334] tabular-nums">
                          <span>
                            {t.map.poolingProgress} {state.hubPoolSim.step}/7
                          </span>
                          <span>
                            {state.hubPoolSim.pooledMeals} / 455 {t.common.meals}
                          </span>
                        </div>
                        <div className="w-full h-1.5 rounded-full bg-white overflow-hidden">
                          <div
                            className="h-full bg-[#139A78] transition-all duration-300"
                            style={{
                              width: `${
                                (state.hubPoolSim.step /
                                  state.hubPoolSim.totalSteps) *
                                100
                              }%`,
                            }}
                          />
                        </div>
                      </div>
                    ) : (
                      <div className="text-[10px] font-mono text-[#4C5D54] truncate tabular-nums">
                        {poolStats.equation} · {t.common.veg}{' '}
                        {poolStats.vegConfirmed} / {t.common.nonVeg}{' '}
                        {poolStats.nonVegConfirmed}
                        {poolStats.expectedTotal > 0
                          ? ` · ~${poolStats.expectedTotal} ${t.common.expected}`
                          : ''}
                      </div>
                    )}

                    {isCoordinator &&
                      !state.hubPoolSim?.running &&
                      poolStats.confirmedTotal < 300 && (
                        <button
                          type="button"
                          onClick={() => {
                            setMapViewMode('pool');
                            startHubPoolSimulation();
                          }}
                          className="w-full min-h-[34px] px-3 py-1.5 rounded-lg bg-[#139A78] hover:bg-[#0F8265] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                        >
                          <Droplets className="w-3.5 h-3.5" />
                          <span>{t.map.sim7Kitchens}</span>
                        </button>
                      )}
                  </div>
                );

                const requestMealsFormCard = (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      const res = submitCustomPoolRequest({
                        requesterKind,
                        existingCentreId:
                          requesterKind === 'ashram' &&
                          selectedAshramId !== '__custom__'
                            ? selectedAshramId
                            : undefined,
                        customName:
                          requesterKind === 'individual' ||
                          selectedAshramId === '__custom__'
                            ? customRequesterName
                            : undefined,
                        neighbourhood: customNeighbourhood,
                        servingsNeeded: Math.max(1, requestMealsCount),
                        dietNeed: requestDiet,
                      });
                      if (res.centreId) {
                        setSelected({ kind: 'centre', id: res.centreId });
                        if (res.location) {
                          flyToLocation(res.location, 16);
                        }
                      }
                      setCustomRequesterName('');
                    }}
                    className={`p-3 rounded-xl bg-[#FAF8F3] border space-y-2.5 ${
                      prioritizeRequestForm
                        ? 'border-[#139A78]/50 ring-2 ring-[#139A78]/15'
                        : 'border-[#EAE6DD]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#154334]">
                        {t.map.requestMealsHubTitle}
                      </span>
                      <div className="flex items-center gap-0.5 p-0.5 bg-[#F3EFE6] rounded-lg border border-[#EAE6DD]">
                        <button
                          type="button"
                          onClick={() => {
                            setRequesterKind('ashram');
                            setRequestMealsCount(50);
                          }}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                            requesterKind === 'ashram'
                              ? 'bg-white text-[#154334] shadow-xs'
                              : 'text-[#6B7280]'
                          }`}
                        >
                          <Building2 className="w-3 h-3 text-[#139A78]" />
                          <span>{t.map.ashramBtn}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRequesterKind('individual');
                            setRequestMealsCount(4);
                          }}
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                            requesterKind === 'individual'
                              ? 'bg-white text-[#154334] shadow-xs'
                              : 'text-[#6B7280]'
                          }`}
                        >
                          <UserPlus className="w-3 h-3 text-[#EA6C53]" />
                          <span>{t.map.individualBtn}</span>
                        </button>
                      </div>
                    </div>

                    {requesterKind === 'ashram' ? (
                      <div className="space-y-2">
                        <select
                          value={selectedAshramId}
                          onChange={(e) => setSelectedAshramId(e.target.value)}
                          aria-label="Select Ashram or Home"
                          className="w-full min-h-[36px] px-2.5 rounded-lg bg-white border border-[#EAE6DD] text-xs font-medium text-[#2A2F38]"
                        >
                          {areaCentres
                            .filter((c) => c.type !== 'individual')
                            .map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} ({c.neighbourhood})
                              </option>
                            ))}
                          <option value="__custom__">+ {t.areaPool.newWalkIn}</option>
                        </select>

                        {selectedAshramId === '__custom__' && (
                          <input
                            type="text"
                            value={customRequesterName}
                            onChange={(e) => setCustomRequesterName(e.target.value)}
                            placeholder={t.areaPool.nameOptional}
                            required
                            className="w-full min-h-[36px] px-2.5 rounded-lg bg-white border border-[#EAE6DD] text-xs text-[#2A2F38]"
                          />
                        )}
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-1.5">
                        <input
                          type="text"
                          value={customRequesterName}
                          onChange={(e) => setCustomRequesterName(e.target.value)}
                          placeholder={t.areaPool.nameOptional}
                          required
                          className="min-h-[36px] px-2.5 rounded-lg bg-white border border-[#EAE6DD] text-xs text-[#2A2F38]"
                        />
                        <input
                          type="text"
                          value={customNeighbourhood}
                          onChange={(e) => setCustomNeighbourhood(e.target.value)}
                          placeholder={t.landing.neighbourhood}
                          className="min-h-[36px] px-2.5 rounded-lg bg-white border border-[#EAE6DD] text-xs text-[#2A2F38]"
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-2 gap-1.5">
                      <div className="flex items-center gap-1 bg-white border border-[#EAE6DD] rounded-lg px-2 min-h-[36px]">
                        <span className="text-[11px] text-[#6B7280]">
                          {t.common.meals}:
                        </span>
                        <input
                          type="number"
                          min={1}
                          max={requesterKind === 'individual' ? 25 : 200}
                          value={requestMealsCount}
                          onChange={(e) =>
                            setRequestMealsCount(Number(e.target.value) || 1)
                          }
                          className="w-full font-mono text-xs font-bold text-[#154334] bg-transparent focus:outline-none tabular-nums"
                        />
                      </div>
                      <select
                        value={requestDiet}
                        onChange={(e) =>
                          setRequestDiet(e.target.value as CentreDietNeed)
                        }
                        aria-label="Dietary preference"
                        className="min-h-[36px] px-2 rounded-lg bg-white border border-[#EAE6DD] text-xs text-[#2A2F38]"
                      >
                        <option value="veg">
                          {localizeDietNeed('veg', state.language)}
                        </option>
                        <option value="soft-veg">
                          {localizeDietNeed('soft-veg', state.language)}
                        </option>
                        <option value="non-veg-ok">
                          {localizeDietNeed('non-veg-ok', state.language)}
                        </option>
                      </select>
                    </div>

                    <button
                      type="submit"
                      disabled={
                        poolStats.confirmedTotal - poolStats.allocatedTotal <= 0
                      }
                      className="w-full min-h-[36px] px-3 py-1.5 rounded-lg bg-[#154334] hover:bg-[#0E3125] disabled:opacity-45 text-white text-xs font-bold transition-colors cursor-pointer"
                    >
                      {t.map.requestMealsCta} ({requestMealsCount})
                    </button>
                  </form>
                );

                return (
                  <div className="space-y-3">
                    {prioritizeRequestForm ? (
                      <>
                        {requestMealsFormCard}
                        {hubPoolDashCard}
                      </>
                    ) : (
                      <>
                        {hubPoolDashCard}
                        {requestMealsFormCard}
                      </>
                    )}

                    {isCoordinator && (
                      <div className="space-y-1.5 max-h-[165px] overflow-y-auto pr-0.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-[#52525B]">
                          <span>
                            {t.map.donatingKitchens} (
                            {poolStats.confirmedPoolNodes.length})
                          </span>
                          <span className="font-mono text-[10px] text-[#6B7280] tabular-nums">
                            {t.map.expiredPruned}: {poolStats.expiredCount}
                          </span>
                        </div>
                        {poolStats.confirmedPoolNodes.length === 0 ? (
                          <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs text-[#6B7280]">
                            {t.map.sim7Kitchens}
                          </div>
                        ) : (
                          poolStats.confirmedPoolNodes.map(({ batch, spoilage }) => {
                            const rest = areaRestaurants.find(
                              (r) => r.id === batch.restaurantId,
                            );
                            const isSel =
                              selected?.kind === 'restaurant' &&
                              selected.id === batch.restaurantId;
                            return (
                              <div
                                key={batch.id}
                                onClick={() => {
                                  if (rest) {
                                    setSelected({ kind: 'restaurant', id: rest.id });
                                    flyToLocation(rest.location, 16);
                                  }
                                }}
                                className={`p-2 rounded-xl border transition-colors flex items-center justify-between gap-2 cursor-pointer ${
                                  isSel
                                    ? 'bg-[#EFF7F4] border-[#139A78]'
                                    : 'bg-[#FAF8F3] border-[#EAE6DD] hover:border-[#139A78]'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-bold text-[#2A2F38] truncate">
                                    {batch.restaurantName}
                                  </div>
                                  <div className="text-[10px] font-mono text-[#6B7280] tabular-nums">
                                    {batch.id} · {batch.allocatedServings}/
                                    {batch.confirmedServings} · {t.common.safeLeft}{' '}
                                    {spoilage.safeTimeLeftMinutes}m
                                  </div>
                                </div>
                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="px-2 py-0.5 rounded-md bg-[#E6F8F3] text-[#154334] font-mono text-xs font-bold tabular-nums">
                                    +{batch.confirmedServings}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      openBatchTwin(batch.id);
                                      onOpenTwin(batch.id);
                                    }}
                                    title={t.common.inspect3d}
                                    className="text-[#154334] hover:text-[#139A78] cursor-pointer"
                                  >
                                    <Box className="w-4 h-4" />
                                  </button>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                );
              })()}

            {/* TAB 2: NODE INSPECTOR */}
            {rightTab === 'inspector' && (
              <>
                {!selected && (
                  <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-center space-y-2">
                    <MapPin className="w-5 h-5 text-[#139A78] mx-auto" />
                    <div className="text-xs font-semibold text-[#2A2F38]">
                      {t.map.selectMarkerTitle}
                    </div>
                    <p className="text-[11px] text-[#6B7280]">
                      {t.map.selectMarkerDesc}
                    </p>
                  </div>
                )}

                {selectedRestaurant && (
                  <div className="space-y-3">
                    <div className="sage-editorial-card p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-[11px] font-medium text-[#139A78]">
                            {t.roles.restaurant} ·{' '}
                            {selectedRestaurant.neighbourhood}
                          </div>
                          <h4 className="font-display text-base font-bold text-[#154334]">
                            {selectedRestaurant.name}
                          </h4>
                        </div>
                        <div className="w-12 shrink-0 hidden sm:block">
                          <MapScooterVignette />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[#4C5D54] tabular-nums">
                        <span>{selectedRestaurant.cuisine}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t.common.closes} {selectedRestaurant.closingTime}
                        </span>
                        {travelToHub && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-[#154334]">
                              {travelToHub.distanceKm} km ({travelToHub.minutes}m)
                            </span>
                          </>
                        )}
                      </div>
                      {currentAreaHub && (
                        <button
                          type="button"
                          onClick={() =>
                            handleRequestRoadRoute({
                              key: `${selectedRestaurant.id}->${currentAreaHub.id}`,
                              origin: selectedRestaurant.location,
                              destination: currentAreaHub.location,
                              label: `${selectedRestaurant.name} → ${currentAreaHub.name}`,
                            })
                          }
                          className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <RouteIcon className="w-3.5 h-3.5" />
                          <span>Google Road Route to Hub</span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-xs font-semibold text-[#52525B]">
                        <span>{t.map.activeFoodBatches}</span>
                        <span className="font-mono text-[11px] text-[#6B7280] tabular-nums">
                          {
                            state.batches.filter(
                              (b) => b.restaurantId === selectedRestaurant.id,
                            ).length
                          }
                        </span>
                      </div>
                      {state.batches.filter(
                        (b) => b.restaurantId === selectedRestaurant.id,
                      ).length === 0 ? (
                        <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs text-[#6B7280]">
                          {t.restaurant.noBatchesYet}
                        </div>
                      ) : (
                        state.batches
                          .filter((b) => b.restaurantId === selectedRestaurant.id)
                          .map((batch) => {
                            const sp = evaluateBatchSpoilage(
                              batch,
                              referenceTimeMs,
                            );
                            return (
                              <div
                                key={batch.id}
                                className="p-2.5 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] space-y-1.5"
                              >
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-mono font-bold text-[#154334]">
                                    {batch.id} ·{' '}
                                    {localizeStage(batch.stage, state.language)}
                                  </span>
                                  <StatusIndicator status={sp.status} compact />
                                </div>
                                <p className="text-xs font-medium text-[#2A2F38]">
                                  {batch.dishSummary}
                                </p>
                                <div className="flex items-center justify-between text-xs text-[#6B7280] tabular-nums">
                                  <span>
                                    {batch.confirmedServings ||
                                      batch.expectedServings}{' '}
                                    {t.common.servShort} · {t.common.safeLeft}{' '}
                                    {sp.safeTimeLeftMinutes}m
                                  </span>
                                  {isCoordinator && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        openBatchTwin(batch.id);
                                        onOpenTwin(batch.id);
                                      }}
                                      className="font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Box className="w-3.5 h-3.5" />
                                      <span>{t.common.inspect3d}</span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                      )}
                    </div>
                  </div>
                )}

                {selectedHub && (
                  <div className="space-y-3">
                    <div className="sage-editorial-card p-3 space-y-1.5">
                      <div className="text-[11px] font-medium text-[#139A78]">
                        {t.tabs.areaPool}
                      </div>
                      <h4 className="font-display text-base font-bold text-[#154334]">
                        {selectedHub.name}
                      </h4>
                      <p className="text-[11px] text-[#4C5D54]">
                        {selectedHub.neighbourhood} · {selectedHub.managerName}
                      </p>
                      <div className="pt-1 text-xs font-mono font-semibold text-[#154334] tabular-nums">
                        {t.nav.pool}: {poolStats.confirmedTotal}{' '}
                        {t.common.servShort} · {selectedHub.capacityServings}
                      </div>
                    </div>
                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[#52525B]">
                        {t.map.batchesAtHub}
                      </div>
                      {state.batches.filter((b) => b.stage === 'At hub')
                        .length === 0 ? (
                        <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs text-[#6B7280]">
                          {t.hub.noIncoming}
                        </div>
                      ) : (
                        state.batches
                          .filter((b) => b.stage === 'At hub')
                          .map((b) => (
                            <div
                              key={b.id}
                              className="p-2.5 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] flex items-center justify-between gap-2"
                            >
                              <div className="text-xs">
                                <div className="font-mono font-bold text-[#154334]">
                                  {b.id} · {b.confirmedServings}{' '}
                                  {t.common.servShort}
                                </div>
                                <div className="text-[#2A2F38]">
                                  {b.restaurantName}
                                </div>
                              </div>
                              {isCoordinator && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    openBatchTwin(b.id);
                                    onOpenTwin(b.id);
                                  }}
                                  className="text-xs font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Box className="w-3.5 h-3.5" />
                                  <span>{t.common.inspect3d}</span>
                                </button>
                              )}
                            </div>
                          ))
                      )}
                    </div>
                  </div>
                )}

                {selectedCentre && (
                  <div className="space-y-3">
                    <div className="blush-editorial-card p-3 space-y-2">
                      <div>
                        <div className="text-[11px] font-medium text-[#EA6C53]">
                          {localizeCentreType(
                            selectedCentre.type,
                            state.language,
                          )}
                        </div>
                        <h4 className="font-display text-base font-bold text-[#2A2F38]">
                          {selectedCentre.name}
                        </h4>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#52525B] tabular-nums">
                        <span>{selectedCentre.neighbourhood}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {selectedCentre.isOpen
                            ? t.common.open
                            : t.common.closed}{' '}
                          ({selectedCentre.openUntil})
                        </span>
                        <span aria-hidden="true">·</span>
                        <span>
                          {t.centre.capacityPeople} {selectedCentre.capacity}
                        </span>
                        {travelToHub && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono font-semibold text-[#154334]">
                              {travelToHub.distanceKm} km
                            </span>
                          </>
                        )}
                      </div>
                      {!selectedCentre.hasPhoneUser && (
                        <p className="text-[11px] font-medium text-[#B45309]">
                          {t.common.noPhonePoint} ·{' '}
                          {selectedCentre.defaultVolunteerName}
                        </p>
                      )}
                      {currentAreaHub && (
                        <button
                          type="button"
                          onClick={() =>
                            handleRequestRoadRoute({
                              key: `${currentAreaHub.id}->${selectedCentre.id}`,
                              origin: currentAreaHub.location,
                              destination: selectedCentre.location,
                              label: `${currentAreaHub.name} → ${selectedCentre.name}`,
                            })
                          }
                          className="w-full min-h-[32px] px-2.5 py-1 rounded-lg bg-[#154334] hover:bg-[#0E3125] text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                        >
                          <RouteIcon className="w-3.5 h-3.5" />
                          <span>Google Road Route from Hub</span>
                        </button>
                      )}
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[#52525B]">
                        {t.map.requestsAndDeliveries}
                      </div>
                      {state.requests.filter(
                        (r) => r.centreId === selectedCentre.id,
                      ).length === 0 ? (
                        <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs text-[#6B7280]">
                          {t.centre.noDeliveriesMsg}
                        </div>
                      ) : (
                        state.requests
                          .filter((r) => r.centreId === selectedCentre.id)
                          .map((req) => (
                            <div
                              key={req.id}
                              className="p-2.5 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs space-y-1 tabular-nums"
                            >
                              <div className="flex items-center justify-between">
                                <span className="font-mono font-bold text-[#154334]">
                                  {req.id} ·{' '}
                                  {localizeRequestStatus(
                                    req.status,
                                    state.language,
                                  )}
                                </span>
                                <span className="text-[11px] text-[#6B7280]">
                                  {req.neededByLabel}
                                </span>
                              </div>
                              <div className="text-[#2A2F38]">
                                {t.common.needed}: {req.servingsNeeded} (
                                {localizeDietNeed(req.dietNeed, state.language)}
                                ) · {t.common.allocated}: {req.servingsAllocated}{' '}
                                · {t.common.received}: {req.servingsReceived}
                              </div>
                            </div>
                          ))
                      )}
                    </div>
                  </div>
                )}

                {selectedDriver && (
                  <div className="space-y-3">
                    <div className="blush-editorial-card p-3 space-y-1.5">
                      <div className="text-[11px] font-medium text-[#EA6C53]">
                        {selectedDriver.partnerType}
                      </div>
                      <h4 className="font-display text-base font-bold text-[#2A2F38]">
                        {selectedDriver.name}
                      </h4>
                      <p className="text-[11px] text-[#52525B] tabular-nums">
                        {selectedDriver.vehicle} ·{' '}
                        <strong>
                          {localizeDriverStatus(
                            selectedDriver.status,
                            state.language,
                          )}
                        </strong>{' '}
                        · {selectedDriver.completedDeliveries}{' '}
                        {t.common.completed}
                      </p>
                    </div>

                    <div className="space-y-2">
                      <div className="text-xs font-semibold text-[#52525B]">
                        {t.map.assignedDeliveries}
                      </div>
                      {areaActiveJobs.filter(
                        (j) => j.driverId === selectedDriver.id,
                      ).length === 0 ? (
                        <div className="p-3 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs text-[#6B7280]">
                          {t.driver.noPickupsTitle}
                        </div>
                      ) : (
                        areaActiveJobs
                          .filter((j) => j.driverId === selectedDriver.id)
                          .map((job) => {
                            const nextStop = job.stops.find((s) => !s.completed);
                            return (
                              <div
                                key={job.id}
                                className="p-2.5 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-xs space-y-2 tabular-nums"
                              >
                                <div className="flex items-center justify-between">
                                  <span className="font-mono font-bold text-[#154334]">
                                    {job.id} ·{' '}
                                    {localizeJobStatus(
                                      job.status,
                                      state.language,
                                    )}
                                  </span>
                                  <span className="text-[11px] text-[#6B7280]">
                                    {job.routeMode === 'via-hub'
                                      ? t.areaPool.viaHubRecheck
                                      : t.areaPool.directPriority}{' '}
                                    · {job.estimatedMinutes}m
                                  </span>
                                </div>
                                <div className="text-[#2A2F38] font-medium">
                                  {job.restaurantName} → {job.centreName} (
                                  {job.servings} {t.common.servShort})
                                </div>
                                <div className="w-full h-1.5 rounded-full bg-[#EAE6DD] overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-[#139A78]"
                                    style={{
                                      width: `${Math.max(
                                        10,
                                        Math.round(job.progress * 100),
                                      )}%`,
                                    }}
                                  />
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  {nextStop && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleRequestRoadRoute({
                                          key: `job-${job.id}->${nextStop.id}`,
                                          origin: selectedDriver.location,
                                          destination: nextStop.location,
                                          label: `${job.driverName} → ${nextStop.label}`,
                                        })
                                      }
                                      className="text-xs font-semibold text-[#1A73E8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <RouteIcon className="w-3.5 h-3.5" />
                                      <span>Road Route</span>
                                    </button>
                                  )}
                                  {isCoordinator && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        openBatchTwin(job.batchId);
                                        onOpenTwin(job.batchId);
                                      }}
                                      className="text-xs font-semibold text-[#154334] hover:underline inline-flex items-center gap-1 cursor-pointer"
                                    >
                                      <Box className="w-3.5 h-3.5" />
                                      <span>
                                        {job.batchId} · {t.common.inspect3d}
                                      </span>
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })
                      )}
                    </div>
                  </div>
                )}
              </>
            )}

            {/* TAB 3: ACTIVE DISPATCH ROUTES */}
            {rightTab === 'routes' && (
              <div className="space-y-2.5 max-h-[410px] overflow-y-auto pr-0.5">
                {areaActiveJobs.length === 0 ? (
                  <div className="p-4 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] text-center space-y-2">
                    <RouteIcon className="w-5 h-5 text-[#9CA3AF] mx-auto" />
                    <p className="text-xs text-[#6B7280]">
                      {t.map.noActiveRoutes}
                    </p>
                  </div>
                ) : (
                  areaActiveJobs.map((job) => {
                    const rest = state.restaurants.find(
                      (r) => r.id === job.restaurantId,
                    );
                    const centre = state.centres.find(
                      (c) => c.id === job.centreId,
                    );
                    const routeStops = job.stops.filter(s => !s.completed);
                    const driver = state.drivers.find(d => d.id === job.driverId);
                    const points = routeStops.map(s => s.location);
                    if (points.length === 1 && driver) points.unshift(driver.location);
                    const routeOrigin = points[0];
                    const routeDestination = points[points.length - 1];
                    const isActiveDriver =
                      selected?.kind === 'driver' &&
                      selected.id === job.driverId;
                    return (
                      <div
                        key={job.id}
                        className={`p-2.5 rounded-xl border transition-colors space-y-1.5 ${
                          isActiveDriver
                            ? 'bg-[#EFF7F4] border-[#139A78]'
                            : 'bg-[#FAF8F3] border-[#EAE6DD] hover:border-[#139A78]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setSelected({ kind: 'driver', id: job.driverId });
                            if (rest) flyToLocation(rest.location, 15);
                          }}
                          className="w-full text-left space-y-1 cursor-pointer"
                        >
                          <div className="flex items-center justify-between text-xs tabular-nums">
                            <span className="font-mono font-bold text-[#154334]">
                              {job.batchId} · {job.servings} {t.common.servShort}
                            </span>
                            <span className="text-[11px] font-semibold text-[#EA6C53] inline-flex items-center gap-1">
                              <Clock className="w-3 h-3" />
                              <span>{job.estimatedMinutes}m</span>
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-[#2A2F38] truncate">
                            {job.restaurantName} → {job.centreName}
                          </div>
                          <div className="flex items-center justify-between text-[11px] text-[#6B7280]">
                            <span>
                              {job.driverName} ·{' '}
                              {localizeJobStatus(job.status, state.language)}
                            </span>
                            <span className="font-mono">
                              {job.routeMode === 'via-hub'
                                ? t.areaPool.viaHubRecheck
                                : t.areaPool.directPriority}
                            </span>
                          </div>
                        </button>
                        {points.length >= 2 && routeOrigin && routeDestination && (
                          <button
                            type="button"
                            onClick={() =>
                              handleRequestRoadRoute({
                                key: `dispatch-${job.id}`,
                                origin: routeOrigin,
                                destination: routeDestination,
                                intermediates: points.slice(1, -1),
                                label: `${job.restaurantName} → ${job.centreName}`,
                              })
                            }
                            className="w-full min-h-[28px] px-2 rounded-lg border border-[#EAE6DD] bg-white hover:bg-[#EFF7F4] text-[11px] font-semibold text-[#1A73E8] inline-flex items-center justify-center gap-1 cursor-pointer"
                          >
                            <RouteIcon className="w-3 h-3" />
                            <span>View Google Road Route</span>
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Quick Jump to Active Batches (Hub & Admin only) */}
          {isCoordinator && (
            <div className="pt-3 border-t border-[#EAE6DD] space-y-2">
              <div className="text-xs font-semibold text-[#52525B] flex items-center gap-1.5">
                <Navigation className="w-3.5 h-3.5 text-[#139A78]" />
                <span>{t.map.quickInspectBatches}</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {areaBatches.slice(0, 6).map((b) => (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => {
                      openBatchTwin(b.id);
                      onOpenTwin(b.id);
                    }}
                    className="px-2.5 py-1 rounded-md bg-[#F3EFE6] hover:bg-[#EFF7F4] border border-[#EAE6DD] text-xs font-mono font-semibold text-[#154334] transition-colors cursor-pointer"
                  >
                    {b.id}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Google Places Search for Basavanagudi & Jayanagar */}
          <div className="pt-3 border-t border-[#EAE6DD] space-y-2">
            <button
              type="button"
              onClick={() => setPlacesPanelOpen((o) => !o)}
              className="w-full flex items-center justify-between gap-2 text-xs font-semibold text-[#154334] hover:text-[#139A78] cursor-pointer"
            >
              <span className="inline-flex items-center gap-1.5">
                <Compass className="w-3.5 h-3.5 text-[#1A73E8]" />
                <span>Find Places in Basavanagudi &amp; Jayanagar</span>
              </span>
              {placesPanelOpen ? (
                <ChevronUp className="w-3.5 h-3.5 text-[#6B7280]" />
              ) : (
                <ChevronDown className="w-3.5 h-3.5 text-[#6B7280]" />
              )}
            </button>

            {placesPanelOpen && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleSearchGooglePlaces(placesQuery, placesCategory);
                }}
                className="p-2.5 rounded-xl bg-[#FAF8F3] border border-[#EAE6DD] space-y-2 text-xs"
              >
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ['restaurant', 'Kitchens', 'Restaurants in Basavanagudi Jayanagar'],
                      ['shelter', 'Shelters', 'Old age home orphanage in Jayanagar Basavanagudi'],
                      ['temple', 'Temples', 'Temple in Basavanagudi Jayanagar'],
                      ['banquet', 'Kalyana Mantapa', 'Convention marriage hall Basavanagudi Jayanagar'],
                    ] as const
                  ).map(([cat, chipLabel, presetQuery]) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setPlacesCategory(cat);
                        setPlacesQuery(presetQuery);
                        void handleSearchGooglePlaces(presetQuery, cat);
                      }}
                      className={`px-2 py-1 rounded-md text-[11px] font-semibold border cursor-pointer ${
                        placesCategory === cat
                          ? 'bg-[#154334] text-white border-[#154334]'
                          : 'bg-white text-[#52525B] border-[#EAE6DD] hover:border-[#139A78]'
                      }`}
                    >
                      {chipLabel}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={placesQuery}
                    onChange={(e) => setPlacesQuery(e.target.value)}
                    placeholder="e.g. Vidyarthi Bhavan, Jayanagar 4th Block"
                    className="flex-1 min-h-[34px] px-2.5 py-1 rounded-lg border border-[#EAE6DD] bg-white text-xs text-[#2A2F38]"
                  />
                  <button
                    type="submit"
                    disabled={placesLoading || !placesQuery.trim()}
                    className="min-h-[34px] px-3 py-1 rounded-lg bg-[#1A73E8] hover:bg-[#1558B0] disabled:opacity-45 text-white text-xs font-semibold cursor-pointer shrink-0"
                  >
                    {placesLoading ? '...' : 'Search'}
                  </button>
                </div>

                {placesError && (
                  <p className="text-[11px] font-medium text-[#B91C1C]">
                    {placesError}
                  </p>
                )}

                {discoveredPlaces.length > 0 && (
                  <div className="space-y-1.5 max-h-[165px] overflow-y-auto pt-1">
                    <div className="flex items-center justify-between text-[10px] font-semibold text-[#52525B]">
                      <span>
                        Google Maps Results ({discoveredPlaces.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setDiscoveredPlaces([]);
                          setSelectedPlaceId(null);
                        }}
                        className="text-[#6B7280] hover:text-[#2A2F38] underline cursor-pointer"
                      >
                        Clear
                      </button>
                    </div>
                    {discoveredPlaces.map((p) => {
                      const dist = estimateRoadTravel(
                        p.location,
                        currentAreaHub?.location ?? BASAVANAGUDI_JAYANAGAR_CENTER,
                      );
                      const isSel = selectedPlaceId === p.id;
                      return (
                        <div
                          key={p.id}
                          className={`flex items-center justify-between gap-2 border rounded-lg px-2.5 py-1.5 ${
                            isSel
                              ? 'bg-[#EFF7F4] border-[#1A73E8]'
                              : 'bg-white border-[#EAE6DD]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedPlaceId(p.id);
                              setSelected(null);
                              flyToLocation(p.location, 16);
                            }}
                            className="text-left min-w-0 flex-1 cursor-pointer"
                          >
                            <div className="text-[11px] font-semibold text-[#2A2F38] truncate">
                              {p.name}
                            </div>
                            <div className="text-[10px] text-[#6B7280] truncate">
                              {p.typeLabel ? `${p.typeLabel} · ` : ''}
                              {dist.distanceKm} km from Hub · {p.address}
                            </div>
                          </button>
                          {p.googleMapsUri && (
                            <a
                              href={p.googleMapsUri}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="text-[#1A73E8] hover:text-[#1558B0] shrink-0"
                              title="Open in Google Maps"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
