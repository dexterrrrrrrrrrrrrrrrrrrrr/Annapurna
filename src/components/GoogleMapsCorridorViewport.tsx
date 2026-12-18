import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  APILoadingStatus,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useAdvancedMarkerRef,
  useApiLoadingStatus,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import { ExternalLink, Maximize, Minimize, Route as RouteIcon } from 'lucide-react';
import {
  BASAVANAGUDI_JAYANAGAR_BOUNDS,
  BASAVANAGUDI_JAYANAGAR_CENTER,
  BASAVANAGUDI_JAYANAGAR_CORRIDOR_RING,
  bearingDegrees,
  buildArcPath,
  isGoogleMapsQuotaError,
} from '../lib/basavanagudiMapZone';
import { evaluateBatchSpoilage } from '../lib/spoilageEngine';
import {
  localizeCentreType,
  localizeDriverStatus,
  type TRANSLATIONS,
} from '../i18n/translations';
import type {
  Centre,
  CentreRequest,
  CentreType,
  DeliveryJob,
  Driver,
  FoodBatch,
  Hub,
  Language,
  LatLng,
  Restaurant,
  SafetyStatus,
} from '../types';

export type SelectedCorridorEntity =
  | { kind: 'restaurant'; id: string }
  | { kind: 'hub'; id: string }
  | { kind: 'centre'; id: string }
  | { kind: 'driver'; id: string }
  | null;

export type GoogleMapStyleId = 'roadmap' | 'satellite' | 'hybrid' | 'terrain';

export interface GoogleDiscoveredPlace {
  id: string;
  name: string;
  address: string;
  location: LatLng;
  typeLabel?: string;
  businessStatus?: string;
  googleMapsUri?: string;
}

export interface RoadRouteRequest {
  key: string;
  origin: LatLng;
  destination: LatLng;
  intermediates?: LatLng[];
  label: string;
}

export interface ComputedRoadRouteSummary {
  key: string;
  label: string;
  distanceKm: number;
  durationMinutes: number;
}

export interface CameraCommand {
  kind: 'point' | 'fitAll';
  center?: LatLng;
  zoom?: number;
  nonce: number;
}

export interface MapLayerFilters {
  restaurants: boolean;
  hubs: boolean;
  vriddhashram: boolean;
  anathashram: boolean;
  temple: boolean;
  drivers: boolean;
  routes: boolean;
  catchment: boolean;
}

interface GoogleMapsCorridorViewportProps {
  restaurants: Restaurant[];
  hubs: Hub[];
  centres: Centre[];
  drivers: Driver[];
  batches: FoodBatch[];
  requests: CentreRequest[];
  activeJobs: DeliveryJob[];
  confirmedPoolNodes: Array<{
    batch: FoodBatch;
    spoilage: ReturnType<typeof evaluateBatchSpoilage>;
  }>;
  expectedPoolNodes: Array<{
    batch: FoodBatch;
    spoilage: ReturnType<typeof evaluateBatchSpoilage>;
  }>;
  confirmedTotal: number;
  mapViewMode: 'pool' | 'dispatch';
  mapTypeId: GoogleMapStyleId;
  filters: MapLayerFilters;
  onlyActiveSurplus: boolean;
  selected: SelectedCorridorEntity;
  onSelectEntity: (
    entity: SelectedCorridorEntity,
    preferredTab?: 'pool' | 'inspector' | 'routes',
  ) => void;
  discoveredPlaces: GoogleDiscoveredPlace[];
  selectedPlaceId: string | null;
  onSelectPlace: (placeId: string | null) => void;
  onPrefillPlaceToPool?: (place: GoogleDiscoveredPlace) => void;
  cameraCommand: CameraCommand | null;
  roadRouteRequest: RoadRouteRequest | null;
  onRequestRoadRoute: (req: RoadRouteRequest) => void;
  onRoadRouteResult: (
    result: ComputedRoadRouteSummary | null,
    errorMsg?: string,
  ) => void;
  onPlacesLibReady: (placesLib: google.maps.PlacesLibrary | null) => void;
  referenceTimeMs: number;
  language: Language;
  t: (typeof TRANSLATIONS)['en'];
}

interface CachedRoadRoute {
  summary: ComputedRoadRouteSummary;
  path: google.maps.LatLngLiteral[];
  viewport?: google.maps.LatLngBounds | null;
}

type ComputeRoutesPromise = ReturnType<
  typeof google.maps.routes.Route.computeRoutes
>;

const PinAdvancedMarker: React.FC<{
  position: LatLng;
  title: string;
  zIndex: number;
  isSelected: boolean;
  onSelect: () => void;
  onCloseInfo: () => void;
  infoHeader?: React.ReactNode;
  infoContent: React.ReactNode;
  children: React.ReactNode;
}> = ({
  position,
  title,
  zIndex,
  isSelected,
  onSelect,
  onCloseInfo,
  infoHeader,
  infoContent,
  children,
}) => {
  const [markerRef, marker] = useAdvancedMarkerRef();

  return (
    <>
      <AdvancedMarker
        ref={markerRef}
        position={position}
        title={title}
        zIndex={zIndex}
        onClick={onSelect}
      >
        {children}
      </AdvancedMarker>
      {isSelected && marker && (
        <InfoWindow
          anchor={marker}
          headerContent={infoHeader}
          onCloseClick={onCloseInfo}
          onClose={onCloseInfo}
        >
          {infoContent}
        </InfoWindow>
      )}
    </>
  );
};

const RestaurantPinGlyph: React.FC<{
  servings: number;
  expectedServings: number;
  worstStatus: SafetyStatus | null;
  isSelected: boolean;
}> = ({ servings, expectedServings, worstStatus, isSelected }) => {
  const pinColor =
    worstStatus === 'USE_NOW'
      ? '#D97706'
      : worstStatus === 'SAFE'
        ? '#0F766E'
        : expectedServings > 0
          ? '#EA580C'
          : '#4B5563';

  return (
    <div
      className={`relative flex items-end justify-center transition-transform duration-150 ${
        isSelected ? 'scale-115' : 'hover:scale-105'
      }`}
      style={{
        width: 28,
        height: 36,
        filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.32))',
      }}
    >
      <svg width="26" height="34" viewBox="0 0 28 36" fill="none">
        <path
          d="M14 1C6.82 1 1 6.82 1 14c0 9.45 13 21 13 21s13-11.55 13-21C27 6.82 21.18 1 14 1z"
          fill={pinColor}
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <circle cx="14" cy="13.5" r="5" fill="#FFFFFF" opacity="0.95" />
      </svg>
      {servings > 0 && (
        <span className="absolute -top-1 -right-2 bg-[#111827] text-white font-mono font-bold text-[9px] leading-none px-1 py-0.5 rounded border border-white shadow-xs">
          {servings}
        </span>
      )}
    </div>
  );
};

const HubPinGlyph: React.FC<{
  confirmedTotal: number;
  isSelected: boolean;
}> = ({ confirmedTotal, isSelected }) => (
  <div
    className={`relative flex items-end justify-center transition-transform duration-150 ${
      isSelected ? 'scale-115' : 'hover:scale-105'
    }`}
    style={{
      width: 34,
      height: 42,
      filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.36))',
    }}
  >
    <svg width="32" height="40" viewBox="0 0 32 40" fill="none">
      <path
        d="M16 1C7.72 1 1 7.72 1 16c0 10.6 15 23 15 23s15-12.4 15-23C31 7.72 24.28 1 16 1z"
        fill="#154334"
        stroke="#FFFFFF"
        strokeWidth="2.2"
      />
      <text
        x="16"
        y="19.5"
        textAnchor="middle"
        fill="#FFFFFF"
        fontFamily="sans-serif"
        fontWeight="800"
        fontSize="12"
      >
        H
      </text>
    </svg>
    {confirmedTotal > 0 && (
      <span className="absolute -top-1.5 -right-2.5 bg-[#0F766E] text-white font-mono font-bold text-[10px] leading-none px-1.5 py-0.5 rounded border border-white shadow-xs">
        {confirmedTotal}
      </span>
    )}
  </div>
);

const CentrePinGlyph: React.FC<{
  type: CentreType;
  hasOpenNeed: boolean;
  isOpen: boolean;
  isSelected: boolean;
}> = ({ type, hasOpenNeed, isOpen, isSelected }) => {
  const pinColor = !isOpen
    ? '#9CA3AF'
    : type === 'vriddhashram'
      ? '#0D9488'
      : type === 'anathashram'
        ? '#DC2626'
        : type === 'individual'
          ? '#4338CA'
          : '#D97706';
  const letter =
    type === 'vriddhashram'
      ? 'V'
      : type === 'anathashram'
        ? 'A'
        : type === 'individual'
          ? 'I'
          : 'T';

  return (
    <div
      className={`relative flex items-end justify-center transition-transform duration-150 ${
        isSelected ? 'scale-115' : 'hover:scale-105'
      }`}
      style={{
        width: 26,
        height: 34,
        filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.28))',
      }}
    >
      <svg width="24" height="32" viewBox="0 0 26 34" fill="none">
        <path
          d="M13 1C6.37 1 1 6.37 1 13c0 8.65 12 20 12 20s12-11.35 12-20C25 6.37 19.63 1 13 1z"
          fill={pinColor}
          stroke="#FFFFFF"
          strokeWidth="1.8"
        />
        <text
          x="13"
          y="16.5"
          textAnchor="middle"
          fill="#FFFFFF"
          fontFamily="sans-serif"
          fontWeight="700"
          fontSize="10"
        >
          {letter}
        </text>
      </svg>
      {hasOpenNeed && (
        <span className="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-[#EF4444] border-1.5 border-white shadow-xs" />
      )}
    </div>
  );
};

const DriverPinGlyph: React.FC<{
  status: string;
  bearingDeg: number;
  isSelected: boolean;
}> = ({ status, bearingDeg, isSelected }) => {
  const bg =
    status === 'On Delivery'
      ? '#EA580C'
      : status === 'Alerted'
        ? '#DC2626'
        : '#374151';
  return (
    <div
      className={`flex items-center justify-center transition-transform duration-150 ${
        isSelected ? 'scale-115' : ''
      }`}
      style={{
        width: 26,
        height: 26,
        filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.32))',
      }}
    >
      <div
        className="w-6 h-6 rounded-full border-2 border-white flex items-center justify-center"
        style={{
          backgroundColor: bg,
          transform: `rotate(${Math.round(bearingDeg)}deg)`,
        }}
      >
        <svg width="11" height="11" viewBox="0 0 24 24" fill="#FFFFFF">
          <path d="M12 2L19 20L12 16.5L5 20L12 2Z" />
        </svg>
      </div>
    </div>
  );
};

const CorridorCameraController: React.FC<{
  cameraCommand: CameraCommand | null;
  fitPoints: LatLng[];
}> = ({ cameraCommand, fitPoints }) => {
  const map = useMap();
  const coreLib = useMapsLibrary('core');
  const lastHandledNonceRef = useRef<number>(0);

  useEffect(() => {
    if (!map || !cameraCommand || cameraCommand.nonce === lastHandledNonceRef.current) {
      return;
    }
    lastHandledNonceRef.current = cameraCommand.nonce;

    if (cameraCommand.kind === 'point' && cameraCommand.center) {
      map.panTo({
        lat: cameraCommand.center.lat,
        lng: cameraCommand.center.lng,
      });
      if (typeof cameraCommand.zoom === 'number') {
        map.setZoom(cameraCommand.zoom);
      }
      return;
    }

    if (cameraCommand.kind === 'fitAll') {
      if (coreLib && fitPoints.length > 1) {
        const bounds = new coreLib.LatLngBounds();
        fitPoints.forEach((pt) => bounds.extend(pt));
        map.fitBounds(bounds, { top: 64, right: 48, bottom: 72, left: 48 });
      } else {
        map.panTo(BASAVANAGUDI_JAYANAGAR_CENTER);
        map.setZoom(14);
      }
    }
  }, [map, coreLib, cameraCommand, fitPoints]);

  return null;
};

const CorridorVectorOverlays: React.FC<{
  restaurants: Restaurant[];
  hubs: Hub[];
  centres: Centre[];
  activeJobs: DeliveryJob[];
  confirmedPoolNodes: Array<{
    batch: FoodBatch;
    spoilage: ReturnType<typeof evaluateBatchSpoilage>;
  }>;
  expectedPoolNodes: Array<{
    batch: FoodBatch;
    spoilage: ReturnType<typeof evaluateBatchSpoilage>;
  }>;
  mapViewMode: 'pool' | 'dispatch';
  filters: MapLayerFilters;
  selected: SelectedCorridorEntity;
  onSelectEntityRef: React.MutableRefObject<
    (
      entity: SelectedCorridorEntity,
      preferredTab?: 'pool' | 'inspector' | 'routes',
    ) => void
  >;
}> = ({
  restaurants,
  hubs,
  centres,
  activeJobs,
  confirmedPoolNodes,
  expectedPoolNodes,
  mapViewMode,
  filters,
  selected,
  onSelectEntityRef,
}) => {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  const zoneLineRef = useRef<google.maps.Polyline | null>(null);
  const catchmentCircleRef = useRef<google.maps.Circle | null>(null);
  const flowLinesRef = useRef<google.maps.Polyline[]>([]);

  // Operational boundary outline for Basavanagudi & Jayanagar
  useEffect(() => {
    if (!map || !mapsLib) return;
    if (zoneLineRef.current) {
      zoneLineRef.current.setMap(null);
      zoneLineRef.current = null;
    }

    const boundaryLine = new mapsLib.Polyline({
      map,
      path: BASAVANAGUDI_JAYANAGAR_CORRIDOR_RING,
      strokeColor: '#0F766E',
      strokeOpacity: 0.42,
      strokeWeight: 2,
      clickable: false,
      zIndex: 1,
    });
    zoneLineRef.current = boundaryLine;

    return () => {
      boundaryLine.setMap(null);
      if (zoneLineRef.current === boundaryLine) {
        zoneLineRef.current = null;
      }
    };
  }, [map, mapsLib]);

  // Hub 1.5 km catchment circle
  useEffect(() => {
    if (catchmentCircleRef.current) {
      catchmentCircleRef.current.setMap(null);
      catchmentCircleRef.current = null;
    }
    const poolHub = hubs[0];
    if (!map || !mapsLib || !filters.catchment || !filters.hubs || !poolHub) {
      return;
    }

    const circle = new mapsLib.Circle({
      map,
      center: poolHub.location,
      radius: 1500,
      strokeColor: '#0F766E',
      strokeOpacity: 0.45,
      strokeWeight: 1.5,
      fillColor: '#139A78',
      fillOpacity: 0.06,
      clickable: false,
      zIndex: 2,
    });
    catchmentCircleRef.current = circle;

    return () => {
      circle.setMap(null);
      if (catchmentCircleRef.current === circle) {
        catchmentCircleRef.current = null;
      }
    };
  }, [map, mapsLib, filters.catchment, filters.hubs, hubs]);

  // Pool Flow / Dispatch lines (computed purely from local coordinates — 0 API quota cost)
  useEffect(() => {
    flowLinesRef.current.forEach((p) => p.setMap(null));
    flowLinesRef.current = [];

    if (!map || !mapsLib || !filters.routes) return;

    const created: google.maps.Polyline[] = [];
    const poolHub = hubs[0];

    const addInteractiveLine = (
      path: LatLng[],
      options: {
        strokeColor: string;
        strokeWeight: number;
        strokeOpacity: number;
        dashed?: boolean;
      },
      onClickEntity: SelectedCorridorEntity,
    ) => {
      const polyline = new mapsLib.Polyline({
        map,
        path,
        strokeColor: options.strokeColor,
        strokeWeight: options.strokeWeight,
        strokeOpacity: options.dashed ? 0 : options.strokeOpacity,
        zIndex: 4,
        icons: options.dashed
          ? [
              {
                icon: {
                  path: 'M 0,-1 0,1',
                  strokeOpacity: options.strokeOpacity,
                  strokeColor: options.strokeColor,
                  scale: 3,
                },
                offset: '0',
                repeat: '12px',
              },
            ]
          : undefined,
      });

      polyline.addListener('click', () => {
        onSelectEntityRef.current(onClickEntity, 'inspector');
      });
      created.push(polyline);
    };

    if (mapViewMode === 'pool' && poolHub) {
      confirmedPoolNodes.forEach(({ batch, spoilage }, idx) => {
        const rest = restaurants.find((r) => r.id === batch.restaurantId);
        if (!rest) return;
        const isFocused =
          !selected ||
          selected.kind === 'hub' ||
          (selected.kind === 'restaurant' && selected.id === rest.id);
        const curveSign = idx % 2 === 0 ? 1 : -1;
        const path = buildArcPath(rest.location, poolHub.location, 0.12 * curveSign);
        addInteractiveLine(
          path,
          {
            strokeColor: spoilage.status === 'SAFE' ? '#0F766E' : '#D97706',
            strokeWeight: isFocused ? 3.2 : 1.8,
            strokeOpacity: isFocused ? 0.85 : 0.28,
          },
          { kind: 'restaurant', id: rest.id },
        );
      });

      expectedPoolNodes.forEach(({ batch }, idx) => {
        const rest = restaurants.find((r) => r.id === batch.restaurantId);
        if (!rest) return;
        const curveSign = idx % 2 === 0 ? -1 : 1;
        const path = buildArcPath(rest.location, poolHub.location, 0.16 * curveSign);
        addInteractiveLine(
          path,
          {
            strokeColor: '#EA580C',
            strokeWeight: 2,
            strokeOpacity: 0.65,
            dashed: true,
          },
          { kind: 'restaurant', id: rest.id },
        );
      });

      activeJobs.forEach((job, idx) => {
        const centre = centres.find((c) => c.id === job.centreId);
        const rest = restaurants.find((r) => r.id === job.restaurantId);
        if (!centre) return;
        const origin =
          job.routeMode === 'direct' && rest ? rest.location : poolHub.location;
        const curveSign = idx % 2 === 0 ? 1 : -1;
        const path = buildArcPath(origin, centre.location, 0.14 * curveSign);
        addInteractiveLine(
          path,
          {
            strokeColor: '#2563EB',
            strokeWeight: 3,
            strokeOpacity: 0.82,
          },
          { kind: 'centre', id: centre.id },
        );
      });
    }

    if (mapViewMode === 'dispatch') {
      const hasFocusedRoute = activeJobs.some(
        (job) =>
          (selected?.kind === 'restaurant' && selected.id === job.restaurantId) ||
          (selected?.kind === 'centre' && selected.id === job.centreId) ||
          (selected?.kind === 'driver' && selected.id === job.driverId) ||
          (selected?.kind === 'hub' && job.routeMode === 'via-hub'),
      );

      activeJobs.forEach((job, idx) => {
        const rest = restaurants.find((r) => r.id === job.restaurantId);
        const centre = centres.find((c) => c.id === job.centreId);
        if (!rest || !centre) return;

        const isFocused =
          !hasFocusedRoute ||
          (selected?.kind === 'restaurant' && selected.id === job.restaurantId) ||
          (selected?.kind === 'centre' && selected.id === job.centreId) ||
          (selected?.kind === 'driver' && selected.id === job.driverId) ||
          (selected?.kind === 'hub' && job.routeMode === 'via-hub');

        const strokeOpacity = isFocused ? 0.9 : 0.24;
        const strokeWeight = isFocused ? 3.5 : 2;
        const curveSign = idx % 2 === 0 ? 1 : -1;
        const strokeColor = job.routeMode === 'direct' ? '#EA580C' : '#0F766E';

        const drawSeg = (from: LatLng, to: LatLng) => {
          const path = buildArcPath(from, to, 0.13 * curveSign);
          addInteractiveLine(
            path,
            { strokeColor, strokeWeight, strokeOpacity },
            { kind: 'driver', id: job.driverId },
          );
        };

        if (job.stops.length > 2) {
          for (let sIdx = 0; sIdx < job.stops.length - 1; sIdx++) {
            drawSeg(job.stops[sIdx].location, job.stops[sIdx + 1].location);
          }
        } else if (job.routeMode === 'via-hub' && poolHub) {
          drawSeg(rest.location, poolHub.location);
          drawSeg(poolHub.location, centre.location);
        } else {
          drawSeg(rest.location, centre.location);
        }
      });
    }

    flowLinesRef.current = created;

    return () => {
      created.forEach((p) => p.setMap(null));
      if (flowLinesRef.current === created) {
        flowLinesRef.current = [];
      }
    };
  }, [
    map,
    mapsLib,
    filters.routes,
    mapViewMode,
    hubs,
    restaurants,
    centres,
    activeJobs,
    confirmedPoolNodes,
    expectedPoolNodes,
    selected,
    onSelectEntityRef,
  ]);

  return null;
};

/**
 * Computes and renders real Google Maps road directions on explicit user demand
 * using Route.computeRoutes(), with StrictMode in-flight sharing & cache protection.
 */
const GoogleRoadRouteOverlay: React.FC<{
  roadRouteRequest: RoadRouteRequest | null;
  onResultRef: React.MutableRefObject<
    (result: ComputedRoadRouteSummary | null, errorMsg?: string) => void
  >;
}> = ({ roadRouteRequest, onResultRef }) => {
  const map = useMap();
  const routesLib = useMapsLibrary('routes');
  const mapsLib = useMapsLibrary('maps');

  const polylinesRef = useRef<google.maps.Polyline[]>([]);
  const lastFetchedKeyRef = useRef<string | null>(null);
  const inFlightRef = useRef<{ key: string; promise: ComputeRoutesPromise } | null>(
    null,
  );
  const cacheRef = useRef<Record<string, CachedRoadRoute>>({});

  const requestKey = roadRouteRequest?.key ?? '';
  const originLat = roadRouteRequest?.origin.lat ?? 0;
  const originLng = roadRouteRequest?.origin.lng ?? 0;
  const destLat = roadRouteRequest?.destination.lat ?? 0;
  const destLng = roadRouteRequest?.destination.lng ?? 0;
  const routeLabel = roadRouteRequest?.label ?? '';
  const waypointKey = JSON.stringify(roadRouteRequest?.intermediates ?? []);

  useEffect(() => {
    const clearPolylines = () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };

    if (!requestKey || !routesLib || !mapsLib || !map) {
      if (!requestKey) {
        clearPolylines();
        lastFetchedKeyRef.current = null;
      }
      return;
    }

    const renderPathOnMap = (
      path: google.maps.LatLngLiteral[],
      viewport?: google.maps.LatLngBounds | null,
    ) => {
      clearPolylines();
      const halo = new mapsLib.Polyline({
        map,
        path,
        strokeColor: '#FFFFFF',
        strokeOpacity: 0.9,
        strokeWeight: 8,
        zIndex: 18,
      });
      const core = new mapsLib.Polyline({
        map,
        path,
        strokeColor: '#1A73E8',
        strokeOpacity: 0.96,
        strokeWeight: 4.5,
        zIndex: 19,
      });
      polylinesRef.current = [halo, core];
      if (viewport) {
        map.fitBounds(viewport, { top: 64, right: 48, bottom: 72, left: 48 });
      }
    };

    const cached = cacheRef.current[requestKey];
    if (cached) {
      lastFetchedKeyRef.current = requestKey;
      renderPathOnMap(cached.path, cached.viewport);
      onResultRef.current(cached.summary);
      return;
    }

    if (lastFetchedKeyRef.current === requestKey) {
      polylinesRef.current.forEach((p) => {
        if (p.getMap() !== map) p.setMap(map);
      });
      return;
    }

    let cancelled = false;
    const reusesInFlight = inFlightRef.current?.key === requestKey;
    let activePromise: ComputeRoutesPromise;

    if (reusesInFlight && inFlightRef.current) {
      activePromise = inFlightRef.current.promise;
    } else {
      clearPolylines();
      lastFetchedKeyRef.current = null;

      const request: google.maps.routes.ComputeRoutesRequest = {
        origin: { lat: originLat, lng: originLng },
        destination: { lat: destLat, lng: destLng },
        intermediates: (JSON.parse(waypointKey) as LatLng[]).map(location => ({location})),
        travelMode: 'DRIVING' as const,
        fields: ['path', 'distanceMeters', 'durationMillis', 'viewport'],
        internalUsageAttributionIds: ['gmp_mcp_codeassist_v1_aistudio'],
      };

      activePromise = routesLib.Route.computeRoutes(request);
      inFlightRef.current = { key: requestKey, promise: activePromise };
    }

    activePromise
      .then((res) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;

        const route = res?.routes?.[0];
        if (!route || !route.path || route.path.length === 0) {
          onResultRef.current(null, 'No road route returned for this corridor.');
          return;
        }

        const pathLiterals = route.path.map((pt) => {
          const rawLat = pt.lat as number | (() => number);
          const rawLng = pt.lng as number | (() => number);
          return {
            lat: typeof rawLat === 'function' ? rawLat.call(pt) : Number(rawLat),
            lng: typeof rawLng === 'function' ? rawLng.call(pt) : Number(rawLng),
          };
        });
        const distanceKm = Number(
          (((route.distanceMeters ?? 0) as number) / 1000).toFixed(2),
        );
        const durationMinutes = Math.max(
          1,
          Math.round(((route.durationMillis ?? 0) as number) / 60000),
        );
        const summary: ComputedRoadRouteSummary = {
          key: requestKey,
          label: routeLabel,
          distanceKm,
          durationMinutes,
        };
        const oldKeys = Object.keys(cacheRef.current);
        if (oldKeys.length >= 20) delete cacheRef.current[oldKeys[0]];
        cacheRef.current[requestKey] = {
          summary,
          path: pathLiterals,
          viewport: route.viewport ?? null,
        };
        renderPathOnMap(pathLiterals, route.viewport ?? null);
        onResultRef.current(summary);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (inFlightRef.current?.key === requestKey) {
          inFlightRef.current = null;
        }
        lastFetchedKeyRef.current = requestKey;
        if (isGoogleMapsQuotaError(error)) {
          window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
        }
        onResultRef.current(
          null,
          'Unable to load Google road route. Check Routes API access or retry; the estimated route remains visible.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [
    routesLib,
    mapsLib,
    map,
    requestKey,
    originLat,
    originLng,
    destLat,
    destLng,
    routeLabel,
    waypointKey,
    onResultRef,
  ]);

  useEffect(() => {
    return () => {
      polylinesRef.current.forEach((p) => p.setMap(null));
      polylinesRef.current = [];
    };
  }, []);

  return null;
};

const PlacesLibraryBridge: React.FC<{
  onReadyRef: React.MutableRefObject<
    (placesLib: google.maps.PlacesLibrary | null) => void
  >;
}> = ({ onReadyRef }) => {
  const placesLib = useMapsLibrary('places');

  useEffect(() => {
    onReadyRef.current(placesLib ?? null);
  }, [placesLib, onReadyRef]);

  return null;
};

const InnerCorridorMap: React.FC<GoogleMapsCorridorViewportProps> = (props) => {
  const {
    restaurants,
    hubs,
    centres,
    drivers,
    batches,
    requests,
    activeJobs,
    confirmedPoolNodes,
    expectedPoolNodes,
    confirmedTotal,
    mapViewMode,
    mapTypeId,
    filters,
    onlyActiveSurplus,
    selected,
    onSelectEntity,
    discoveredPlaces,
    selectedPlaceId,
    onSelectPlace,
    onPrefillPlaceToPool,
    cameraCommand,
    roadRouteRequest,
    onRequestRoadRoute,
    onRoadRouteResult,
    onPlacesLibReady,
    referenceTimeMs,
    language,
    t,
  } = props;

  const loadingStatus = useApiLoadingStatus();
  const onSelectEntityRef = useRef(onSelectEntity);
  onSelectEntityRef.current = onSelectEntity;

  const onRoadRouteResultRef = useRef(onRoadRouteResult);
  onRoadRouteResultRef.current = onRoadRouteResult;

  const onPlacesLibReadyRef = useRef(onPlacesLibReady);
  onPlacesLibReadyRef.current = onPlacesLibReady;

  useEffect(() => {
    if (loadingStatus === APILoadingStatus.AUTH_FAILURE) {
      window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
    }
  }, [loadingStatus]);

  const poolHub = hubs[0];

  const fitPoints = useMemo<LatLng[]>(() => {
    const pts: LatLng[] = [
      ...restaurants.map((r) => r.location),
      ...centres.map((c) => c.location),
      ...hubs.map((h) => h.location),
    ];
    return pts.length > 0 ? pts : [BASAVANAGUDI_JAYANAGAR_CENTER];
  }, [restaurants, centres, hubs]);

  if (loadingStatus === APILoadingStatus.FAILED) {
    return (
      <div className="w-full h-full flex items-center justify-center p-6 text-center bg-[#FAF8F3]">
        <div className="max-w-sm space-y-2">
          <div className="font-display text-base font-bold text-[#154334]">
            Basavanagudi – Jayanagar Map
          </div>
          <p className="text-xs text-[#52525B]">
            Unable to load Google Maps right now. Please check your network or API
            configuration.
          </p>
        </div>
      </div>
    );
  }

  return (
    <GoogleMap
      className="w-full h-full"
      mapId="DEMO_MAP_ID"
      internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
      defaultCenter={BASAVANAGUDI_JAYANAGAR_CENTER}
      defaultZoom={14}
      minZoom={13}
      maxZoom={19}
      mapTypeId={mapTypeId}
      restriction={{
        latLngBounds: BASAVANAGUDI_JAYANAGAR_BOUNDS,
        strictBounds: false,
      }}
      gestureHandling="greedy"
      mapTypeControl={false}
      streetViewControl={true}
      zoomControl={true}
      fullscreenControl={false}
      scaleControl={true}
      clickableIcons={true}
      onClick={() => {
        onSelectEntity(null);
        onSelectPlace(null);
      }}
    >
      <PlacesLibraryBridge onReadyRef={onPlacesLibReadyRef} />
      <CorridorCameraController cameraCommand={cameraCommand} fitPoints={fitPoints} />
      <CorridorVectorOverlays
        restaurants={restaurants}
        hubs={hubs}
        centres={centres}
        activeJobs={activeJobs}
        confirmedPoolNodes={confirmedPoolNodes}
        expectedPoolNodes={expectedPoolNodes}
        mapViewMode={mapViewMode}
        filters={filters}
        selected={selected}
        onSelectEntityRef={onSelectEntityRef}
      />
      <GoogleRoadRouteOverlay
        roadRouteRequest={roadRouteRequest}
        onResultRef={onRoadRouteResultRef}
      />

      {/* 1. Restaurant Pins */}
      {filters.restaurants &&
        restaurants.map((rest) => {
          const restBatches = batches.filter((b) => b.restaurantId === rest.id);
          const confirmedSum = restBatches
            .filter((b) => b.stage !== 'Expected')
            .reduce((s, b) => s + b.confirmedServings, 0);
          const expectedSum = restBatches
            .filter((b) => b.stage === 'Expected')
            .reduce((s, b) => s + b.expectedServings, 0);

          if (onlyActiveSurplus && confirmedSum === 0 && expectedSum === 0) {
            return null;
          }

          let worstStatus: SafetyStatus | null = null;
          restBatches.forEach((b) => {
            const sp = evaluateBatchSpoilage(b, referenceTimeMs);
            if (sp.status === 'USE_NOW') worstStatus = 'USE_NOW';
            else if (sp.status === 'SAFE' && worstStatus !== 'USE_NOW') {
              worstStatus = 'SAFE';
            }
          });

          const isSelected =
            selected?.kind === 'restaurant' && selected.id === rest.id;

          return (
            <PinAdvancedMarker
              key={`rest-${rest.id}`}
              position={rest.location}
              title={rest.name}
              zIndex={isSelected ? 750 : confirmedSum > 0 ? 320 : 120}
              isSelected={isSelected}
              onSelect={() => {
                onSelectPlace(null);
                onSelectEntity({ kind: 'restaurant', id: rest.id }, 'inspector');
              }}
              onCloseInfo={() => onSelectEntity(null)}
              infoHeader={
                <span className="text-[10px] font-bold uppercase tracking-wide text-[#0F766E]">
                  {t.roles.restaurant} · {rest.neighbourhood}
                </span>
              }
              infoContent={
                <div className="min-w-[195px] max-w-[235px] pt-0.5 space-y-1.5 text-xs text-[#2A2F38]">
                  <div className="font-bold text-sm text-[#154334] leading-snug">
                    {rest.name}
                  </div>
                  <div className="text-[11px] text-[#52525B] tabular-nums">
                    {rest.cuisine} · {t.common.closes} {rest.closingTime}
                  </div>
                  <div className="text-[11px] font-mono font-semibold text-[#154334]">
                    {confirmedSum > 0
                      ? `${confirmedSum} ${t.common.confirmed}`
                      : expectedSum > 0
                        ? `~${expectedSum} ${t.common.expected}`
                        : 'No active surplus'}
                  </div>
                  {poolHub && (
                    <button
                      type="button"
                      onClick={() =>
                        onRequestRoadRoute({
                          key: `${rest.id}->${poolHub.id}`,
                          origin: rest.location,
                          destination: poolHub.location,
                          label: `${rest.name} → ${poolHub.name}`,
                        })
                      }
                      className="w-full min-h-[28px] px-2.5 py-1 rounded-md bg-[#154334] hover:bg-[#0E3125] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RouteIcon className="w-3 h-3" />
                      <span>Road Route to Hub</span>
                    </button>
                  )}
                </div>
              }
            >
              <RestaurantPinGlyph
                servings={confirmedSum}
                expectedServings={expectedSum}
                worstStatus={worstStatus}
                isSelected={isSelected}
              />
            </PinAdvancedMarker>
          );
        })}

      {/* 2. Hub Marker */}
      {filters.hubs &&
        hubs.map((hub) => {
          const isSelected = selected?.kind === 'hub' && selected.id === hub.id;
          return (
            <PinAdvancedMarker
              key={`hub-${hub.id}`}
              position={hub.location}
              title={hub.name}
              zIndex={isSelected ? 780 : 540}
              isSelected={isSelected}
              onSelect={() => {
                onSelectPlace(null);
                onSelectEntity(
                  { kind: 'hub', id: hub.id },
                  mapViewMode === 'pool' ? 'pool' : 'inspector',
                );
              }}
              onCloseInfo={() => onSelectEntity(null)}
              infoHeader={
                <span className="text-[10px] font-bold uppercase tracking-wide text-[#0F766E]">
                  {t.tabs.areaPool}
                </span>
              }
              infoContent={
                <div className="min-w-[195px] max-w-[235px] pt-0.5 space-y-1 text-xs text-[#2A2F38]">
                  <div className="font-bold text-sm text-[#154334] leading-snug">
                    {hub.name}
                  </div>
                  <div className="text-[11px] text-[#52525B]">
                    {hub.neighbourhood} · {hub.managerName}
                  </div>
                  <div className="text-[11px] font-mono font-bold text-[#154334] tabular-nums">
                    {confirmedTotal} {t.common.confirmed} · Cap {hub.capacityServings}
                  </div>
                </div>
              }
            >
              <HubPinGlyph confirmedTotal={confirmedTotal} isSelected={isSelected} />
            </PinAdvancedMarker>
          );
        })}

      {/* 3. Centre Markers */}
      {centres.map((centre) => {
        if (centre.type === 'vriddhashram' && !filters.vriddhashram) return null;
        if (centre.type === 'anathashram' && !filters.anathashram) return null;
        if (centre.type === 'temple' && !filters.temple) return null;

        const openReq = requests.find(
          (r) =>
            r.centreId === centre.id &&
            r.status !== 'Delivered' &&
            r.servingsNeeded > r.servingsAllocated,
        );
        const isSelected =
          selected?.kind === 'centre' && selected.id === centre.id;

        return (
          <PinAdvancedMarker
            key={`centre-${centre.id}`}
            position={centre.location}
            title={centre.name}
            zIndex={isSelected ? 740 : openReq ? 280 : 120}
            isSelected={isSelected}
            onSelect={() => {
              onSelectPlace(null);
              onSelectEntity({ kind: 'centre', id: centre.id }, 'inspector');
            }}
            onCloseInfo={() => onSelectEntity(null)}
            infoHeader={
              <span className="text-[10px] font-bold uppercase tracking-wide text-[#EA580C]">
                {localizeCentreType(centre.type, language)} · {centre.neighbourhood}
              </span>
            }
            infoContent={
              <div className="min-w-[195px] max-w-[235px] pt-0.5 space-y-1.5 text-xs text-[#2A2F38]">
                <div className="font-bold text-sm text-[#17231D] leading-snug">
                  {centre.name}
                </div>
                <div className="text-[11px] text-[#52525B] tabular-nums">
                  {centre.isOpen ? t.common.open : t.common.closed} ({centre.openUntil}) · Cap{' '}
                  {centre.capacity}
                </div>
                {openReq && (
                  <div className="text-[11px] font-mono font-bold text-[#DC2626] tabular-nums">
                    {t.common.needed}: {openReq.servingsNeeded - openReq.servingsAllocated}{' '}
                    {t.common.servShort}
                  </div>
                )}
                {poolHub && (
                  <button
                    type="button"
                    onClick={() =>
                      onRequestRoadRoute({
                        key: `${poolHub.id}->${centre.id}`,
                        origin: poolHub.location,
                        destination: centre.location,
                        label: `${poolHub.name} → ${centre.name}`,
                      })
                    }
                    className="w-full min-h-[28px] px-2.5 py-1 rounded-md bg-[#154334] hover:bg-[#0E3125] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <RouteIcon className="w-3 h-3" />
                    <span>Road Route from Hub</span>
                  </button>
                )}
              </div>
            }
          >
            <CentrePinGlyph
              type={centre.type}
              hasOpenNeed={Boolean(openReq)}
              isOpen={centre.isOpen}
              isSelected={isSelected}
            />
          </PinAdvancedMarker>
        );
      })}

      {/* 4. Driver Markers */}
      {filters.drivers &&
        drivers.map((drv) => {
          if (mapViewMode === 'pool' && drv.status === 'Available') return null;
          const activeJob = activeJobs.find((j) => j.driverId === drv.id);
          const nextStop = activeJob?.stops.find((s) => !s.completed);
          const bearing = nextStop
            ? bearingDegrees(drv.location, nextStop.location)
            : 0;
          const isSelected =
            selected?.kind === 'driver' && selected.id === drv.id;

          return (
            <PinAdvancedMarker
              key={`drv-${drv.id}`}
              position={drv.location}
              title={drv.name}
              zIndex={isSelected ? 820 : 650}
              isSelected={isSelected}
              onSelect={() => {
                onSelectPlace(null);
                onSelectEntity({ kind: 'driver', id: drv.id }, 'inspector');
              }}
              onCloseInfo={() => onSelectEntity(null)}
              infoHeader={
                <span className="text-[10px] font-bold uppercase tracking-wide text-[#EA580C]">
                  {drv.partnerType}
                </span>
              }
              infoContent={
                <div className="min-w-[195px] max-w-[235px] pt-0.5 space-y-1.5 text-xs text-[#2A2F38]">
                  <div className="font-bold text-sm text-[#17231D]">
                    {drv.name}
                  </div>
                  <div className="text-[11px] text-[#52525B]">
                    {drv.vehicle} · {localizeDriverStatus(drv.status, language)}
                  </div>
                  {activeJob && nextStop && (
                    <button
                      type="button"
                      onClick={() =>
                        onRequestRoadRoute({
                          key: `drv-${drv.id}->${nextStop.id}`,
                          origin: drv.location,
                          destination: nextStop.location,
                          label: `${drv.name} → ${nextStop.label}`,
                        })
                      }
                      className="w-full min-h-[28px] px-2.5 py-1 rounded-md bg-[#1A73E8] hover:bg-[#1558B0] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <RouteIcon className="w-3 h-3" />
                      <span>Road Route Next Stop</span>
                    </button>
                  )}
                </div>
              }
            >
              <DriverPinGlyph
                status={drv.status}
                bearingDeg={bearing}
                isSelected={isSelected}
              />
            </PinAdvancedMarker>
          );
        })}

      {/* 5. Google Places Search Pins (Basavanagudi & Jayanagar) */}
      {discoveredPlaces.map((place) => {
        const isSelected = selectedPlaceId === place.id;
        return (
          <PinAdvancedMarker
            key={`place-${place.id}`}
            position={place.location}
            title={place.name}
            zIndex={isSelected ? 840 : 420}
            isSelected={isSelected}
            onSelect={() => {
              onSelectEntity(null);
              onSelectPlace(place.id);
            }}
            onCloseInfo={() => onSelectPlace(null)}
            infoHeader={
              <span className="text-[10px] font-bold uppercase tracking-wide text-[#1A73E8]">
                {place.typeLabel || 'Google Maps Place'}
              </span>
            }
            infoContent={
              <div className="min-w-[205px] max-w-[245px] pt-0.5 space-y-1.5 text-xs text-[#2A2F38]">
                <div className="font-bold text-sm text-[#17231D] leading-snug">
                  {place.name}
                </div>
                {place.address && (
                  <p className="text-[11px] text-[#52525B] leading-snug">
                    {place.address}
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {poolHub && (
                    <button
                      type="button"
                      onClick={() =>
                        onRequestRoadRoute({
                          key: `place-${place.id}->${poolHub.id}`,
                          origin: place.location,
                          destination: poolHub.location,
                          label: `${place.name} → ${poolHub.name}`,
                        })
                      }
                      className="flex-1 min-h-[28px] px-2 py-1 rounded-md bg-[#154334] text-white text-[11px] font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                    >
                      <RouteIcon className="w-3 h-3" />
                      <span>Route to Hub</span>
                    </button>
                  )}
                  {onPrefillPlaceToPool && (
                    <button
                      type="button"
                      onClick={() => onPrefillPlaceToPool(place)}
                      className="min-h-[28px] px-2 py-1 rounded-md border border-[#EAE6DD] bg-[#FAF8F3] hover:bg-[#F3EFE6] text-[#154334] text-[11px] font-semibold cursor-pointer"
                    >
                      + Pool Request
                    </button>
                  )}
                </div>
                {place.googleMapsUri && (
                  <a
                    href={place.googleMapsUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#1A73E8] hover:underline"
                  >
                    <span>View on Google Maps</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            }
          >
            <div
              className={`flex items-center justify-center transition-transform duration-150 ${
                isSelected ? 'scale-120' : 'hover:scale-110'
              }`}
              style={{
                width: 22,
                height: 28,
                filter: 'drop-shadow(0 2px 3px rgba(0,0,0,0.28))',
              }}
            >
              <svg width="20" height="26" viewBox="0 0 24 30" fill="none">
                <path
                  d="M12 1C5.92 1 1 5.92 1 12c0 7.9 11 17 11 17s11-9.1 11-17C23 5.92 18.08 1 12 1z"
                  fill="#1A73E8"
                  stroke="#FFFFFF"
                  strokeWidth="2"
                />
                <circle cx="12" cy="11.5" r="4" fill="#FFFFFF" />
              </svg>
            </div>
          </PinAdvancedMarker>
        );
      })}
    </GoogleMap>
  );
};

export const GoogleMapsCorridorViewport: React.FC<
  GoogleMapsCorridorViewportProps
> = (props) => {
  const apiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';
  // Use viewport fullscreen, not the native Fullscreen API (Safari and embedded WebViews may deny it).
  // The same map stays mounted, preserving its camera, markers and selected route.
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!expanded) return;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setExpanded(false); };
    window.addEventListener('keydown', escape);
    return () => {
      document.body.style.overflow = oldOverflow;
      window.removeEventListener('keydown', escape);
    };
  }, [expanded]);


  if (!apiKey) {
    return (
      <div className="w-full h-full flex items-center justify-center p-6 text-center bg-[#FAF8F3]">
        <div className="max-w-sm space-y-2">
          <div className="font-display text-base font-bold text-[#154334]">
            Basavanagudi – Jayanagar Map
          </div>
          <p className="text-xs text-[#52525B]">
            Google Maps API key is not configured in this environment.
          </p>
        </div>
      </div>
    );
  }

  return (
    <APIProvider
      apiKey={apiKey}
      language="en"
      region="IN"
      libraries={['marker', 'routes', 'places']}
    >
      <div className={expanded ? 'fixed inset-0 z-[9999] bg-white' : 'relative w-full h-full'} data-testid="map-fullscreen-viewport" data-expanded={expanded} style={expanded ? { height: '100dvh', width: '100vw' } : undefined}>
        <InnerCorridorMap {...props} />
        <button type="button" aria-label={expanded ? 'Exit fullscreen map' : 'Open fullscreen map'} aria-pressed={expanded}
          title={expanded ? 'Exit fullscreen map (Esc)' : 'Open fullscreen map'}
          onClick={() => setExpanded(value => !value)}
          className="absolute right-[10px] z-[25] grid place-items-center w-10 h-10 rounded-sm bg-white text-[#52525B] shadow-md hover:text-[#154334] cursor-pointer"
          style={{top: expanded ? 10 : 52}}>
          {expanded ? <Minimize size={20} /> : <Maximize size={20} />}
        </button>
      </div>
    </APIProvider>
  );
};
