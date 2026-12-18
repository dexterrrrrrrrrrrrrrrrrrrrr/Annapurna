# Annapurna — Surplus Food Rescue, Thermal Digital Twin & Autonomous Dispatch Platform

**Annapurna** is a full-stack food-rescue operations platform built for Bengaluru that connects partner kitchens, wedding venues, cold-chain Zone Hubs, volunteer/partner delivery fleets, and shelters/community care centres under one safety-enforced workflow.

Instead of treating surplus food rescue like a basic listing board, Annapurna combines **thermodynamic spoilage physics**, **multivariate machine learning surplus forecasting**, **thermal-constrained Vehicle Routing (CVRPTW)**, **cryptographic custody tracking**, and a **6-parameter AI Allocation Brain** with a mandatory human-in-the-loop confirmation gate.

---

## Core Capabilities

### 1. Six Role-Specific Operational Workspaces
- **Restaurants & Kitchens**: Forecast closing-time surplus with daily ML predictions, snap tray photos or POS/KOT GST bills for structured AI intake, or log kitchen totals hands-free via multilingual Voice Assistant (`English`, `हिन्दी`, `ಕನ್ನಡ`).
- **Events & Weddings**: Pledge high-volume banquet feasts, bulk trays, and post-event surpluses with rapid driver pickup or venue self-drop scheduling.
- **Zone Hubs**: Grade incoming kitchen/event vessels with measured probe temperature checks, visual/packaging sign-offs, and cold/hot storage allocation.
- **Delivery Drivers & Volunteers**: Manage live multi-leg pickup/drop queues (`Direct Express` or `Via Zone Hub`), verify handoffs via live camera QR scanning (`jsQR`), and stream route progress.
- **Community Centres & Shelters**: Request warm meals with strict dietary (`veg`, `jain`, `soft-veg`, `non-veg-ok`) and allergen constraints, track live ETAs, and confirm delivery receipt.
- **City Admin Control Room**: Monitor citywide safety alarms, inspect active batches, run the VRP route planner, and review/confirm plans proposed by the **6-Parameter AI Allocation Brain**.

### 2. 3D Thermodynamic Spoilage Digital Twin (`Three.js` + `spoilageEngine.ts`)
- Simulates vessel cooling in real time using **Newton’s Law of Cooling** adjusted for container insulation (`uncovered`, `covered`, `insulated-hotbox`) and thermal mass scaling (`log2(servings)`).
- Tracks cumulative **danger-zone minutes ($5^\circ\text{C}–60^\circ\text{C}$)** at 1-minute resolution—discrete reheat events raise temperature without ever resetting accumulated bacterial danger time.
- Computes a live **VOC Gas Index ($0–100$)** weighted by dish category sensitivity, warmth peak, and humidity, and fuses optional IoT hardware sensor JSON telemetry.
- Visualizes steam intensity, container scale (`Sample`, `Kitchen GN Pan`, `Catering`, `Mega Depot`), and surface spoilage stages inside an interactive WebGL 3D scene.

### 3. Gradient Boosting Surplus Forecaster (`kitchenForecast.ts`)
- Trains server-side using the original scikit-learn model on historical kitchen daily CSV logs (`prepared`, `consumed`, `footfall`, `rain_mm`, `event_scale`, `holiday`) plus engineered lag and rolling 7-day consumption features.
- Enforces strict chronological walk-forward splits (**65% train / 20% validation / 15% untouched holdout test**) and uses **GradientBoostingRegressor** (100 trees, depth 2, learning rate 0.06, Huber loss, random state 17).
- Auto-selects Gradient Boosting (eligible from 42 prior days) or Same-Weekday Baseline by validation MAE, and computes an **empirical 90th-percentile error band** (`lowSurplus` – `highSurplus`) alongside live Bengaluru rainfall synced from Open-Meteo.

### 4. 6-Parameter AI Allocation & Route Planning Brain (`/api/admin-brain/plan`)
When triggered in the Admin Desk, the server-side AI Brain evaluates six live operational parameters simultaneously:
1. **Food Supply Pool** (verified Zone Hub stock + ready kitchen/event batches)
2. **Shelter Demand & Urgency** (open requests, remaining need, shortfall gap)
3. **Nearest Centres & Road Distances** (road km and travel ETAs)
4. **Live Bengaluru Climate** (live Open-Meteo temperature, precipitation, humidity, and weather-adjusted `trafficDelayFactor`)
5. **Food Safety & Allergen Invariants** (tightest spoilage slack, $<240\text{ min}$ arrival ceiling, zero allergen overlap)
6. **Delivery Partner Fleet & Multi-Leg Routing** (availability, active job load, vehicle fit, and step-by-step leg traces)

All proposals pause at a **Human-in-the-Loop Confirmation Gate** where the Admin can edit quantities, drivers, or route modes before execution.

### 5. Thermal-Constrained Vehicle Routing (`routePlannerEngine.ts`)
- Solves a Capacitated Vehicle Routing Problem with Time Windows and **Thermal Decay Constraints**.
- Builds initial routes with **Nearest-Neighbor + Clarke-Wright savings bias**, then refines stop order via **2-Opt edge reversals** and **Or-Opt stop relocations** while rejecting any shortcut that would push carried meals past the 240-minute thermal danger limit by the final drop-off.

### 6. Tamper-Evident Custody Chain & Signed QR Vouchers (`custodyChain.ts`, `billQrEngine.ts`)
- Chains every physical custody event using a zero-dependency **NIST SHA-256** hash chain (`prevHash -> digest`).
- Generates a binary **Merkle root** per batch and embeds it into an **HMAC-SHA256 signed QR rescue bill** (with HSN/SAC valuation metadata) verified offline via camera QR scan.

---

## System Architecture

```text
+-----------------------------------------------------------------------+
|                       Frontend (React 19 + Vite)                      |
|  - 6 Role Workspaces + Multilingual UI (EN / HI / KN)                 |
|  - Three.js 3D Digital Twin  |  Leaflet / Google Maps Dispatch Map    |
|  - Spoilage Physics, CVRPTW Solver & SHA-256 QR                        |
+-----------------------------------+-----------------------------------+
                                    | HTTPS / JSON (/api/*)
+-----------------------------------v-----------------------------------+
|                   Backend API Server (Node + Express)                 |
|  - /api/analyze-food        (Multimodal dish & serving extraction)    |
|  - /api/analyze-bill        (POS/KOT GST invoice OCR extraction)      |
|  - /api/voice-assistant/*   (Multilingual speech parse & TTS audio)    |
|  - /api/admin-brain/plan    (6-Parameter AI allocation + route plan)  |
|  - /api/kitchen-forecast    (Original Python Gradient Boosting)         |
|  - /api/weather             (Live Open-Meteo Bengaluru forecast)      |
|  - /api/places/*            (OpenStreetMap Nominatim & Overpass)      |
+-----------------------------------------------------------------------+
```

---

## Tech Stack

- **Frontend:** React 19, TypeScript, Vite 8, Tailwind CSS v4, Motion, Lucide Icons
- **3D & Mapping:** Three.js (WebGL), Leaflet, `@vis.gl/react-google-maps`
- **QR & Computer Vision:** `qrcode`, `jsqr`
- **Backend:** Node.js, Express 4, `tsx`, `dotenv`
- **AI & Live Data APIs:** Direct HTTP (Gemini hosted vision; NVIDIA NIM hosted text, speech & fallback vision), Open-Meteo Forecast API, OpenStreetMap Nominatim & Overpass API
- **PWA Support:** Web App Manifest + Network-First Service Worker (`public/sw.js`)

---

## Project Structure

```text
├── public/                     # PWA manifest, service worker, icons, and hero artwork
├── src/
│   ├── components/             # Role workspaces, 3D Digital Twin, AI Brain, Map & QR modals
│   ├── context/                # Sub-navigation context provider
│   ├── i18n/                   # English, Hindi, and Kannada translation bundles
│   ├── lib/                    # Spoilage physics, forecast client, matching, VRP solver, SHA-256 custody & QR
│   ├── store/                  # Seed datasets, localStorage state persistence & actions
│   ├── types/                  # Shared domain TypeScript interfaces
│   └── App.tsx                 # Lazy-loaded role router & shell
├── server.ts                   # Express server, API routes & Vite dev middleware
├── vite.config.ts              # Vite + Tailwind + Rolldown bundle splitting config
├── tsconfig.json               # TypeScript compiler configuration
└── package.json                # Scripts and dependencies
```

---

## Getting Started

### Prerequisites
- **Node.js** v22+
- **npm**
- **Python 3.10–3.13** with the ML dependencies installed (Python 3.12 recommended)
- A **NVIDIA API Key** (and optional **Google Maps JavaScript API Key** for Google Maps layer switching alongside Leaflet/OSM)

### 1. Install Dependencies
```bash
npm install
python3 -m pip install -r ml/requirements.txt
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your keys:
```bash
cp .env.example .env
```

```env
NVIDIA_API_KEY="your_nvidia_api_key"
APP_URL="http://localhost:3000"
VITE_GOOGLE_MAPS_API_KEY="your_google_maps_key"
```

### 3. Run in Development
Starts the Express backend and mounts Vite middleware on port `3000`:
```bash
npm run dev
```

### 4. Type-Check, Build & Run in Production
```bash
npm run lint
npm run build
npm start
```

---

## Safety & Verification Design Principles

- **Strict AI vs. Physics Separation:** Vision models assist intake speed (identifying dishes, diet tags, and POS line items) but **never** certify food as safe to eat—microbiological safety is enforced deterministically by elapsed danger-zone minutes and VOC gas thresholds.
- **Unbreakable Hard Rules:** Expired batches, allergen intersections, diet mismatches, and routes projected to reach $\ge 240$ danger minutes before drop-off are rejected automatically across manual, rule-based, VRP, and AI-assisted flows.
- **Offline-Ready PWA:** Supports installable mobile/desktop usage with offline cache fallback for field drivers and community centre coordinators.

### Donor surplus ML

The Restaurants/Kitchens → Prep & Surplus Forecast and Today’s Plan use the original
`daily-consumption-v3` Python model in `ml/forecast.py`. The bundled
`examples/kitchen-history.csv` is the old repository’s 90-row synthetic demo dataset,
not field observations. Clear sample history using the existing Clear History control before importing independent kitchen records, so the two datasets are not mixed.
The model uses prior-only history, requires 14 records, and retrains on the latest 730
prior rows for each request. It reports the same chronological holdout metrics, feature
importance, and error bands as the original. No fixed artifact or cloud AI key is needed.
The forecasting API needs Python on the server (optionally set `PYTHON_BIN` to your virtualenv interpreter); forecasting is unavailable offline rather than silently using Ridge.

ML regression tests: `python3 -m unittest discover -s ml -p "test_*.py"`.

### Hybrid AI setup

Set `NVIDIA_API_KEY` on the server (never in a Vite variable). Set optional `GEMINI_API_KEY` on the server to use Gemini 3.1 Flash-Lite for food photos and bill OCR (optional `GEMINI_VISION_MODEL` override). Without it, the existing NVIDIA vision path is used. Nemotron 3.5 Lightning handles text/dispatch and Magpie TTS handles English/Hindi. Kannada speech uses the existing browser fallback. Set optional `NVIDIA_VISION_MODEL` and `NVIDIA_TEXT_MODEL` to compatible hosted models if access changes. Hosted prototype quotas and availability may change; use only synthetic/consented examples. The public demo limits hosted AI calls to two concurrent requests, ten per minute and 150 per UTC day per running process (the counter resets upon restart; account-level quotas are authoritative).

### Shared operations across devices
The public URL retains local demo mode. For a private team workspace, apply
`db/shared-operations.sql` to Supabase, provision one row with the SHA-256 hex
digest of a securely generated 32-byte hex token, and configure the server's
`SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `ANNAPURNA_WORKSPACE_HASH`.
Open the same private link (`/#workspace=<token>`) on each device. Keep the
token private: every holder can act in all demo roles. This is a shared demo
workspace, not per-role authenticated production access. The first device
initializes the shared workspace with demo seed data; existing local data is
not silently uploaded. Updates use polling and revision-checked writes; if
another device wins a conflicting write, the app reloads the latest state and
asks the user to retry. Unsynchronized actions remain in memory while the tab
is open. The shared snapshot is bounded; large photo attachments may exceed
the size limit. No additional Render service or disk is required.
