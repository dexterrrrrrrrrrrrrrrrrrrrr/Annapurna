import express from 'express';
import { sharedOperationsHandler } from './sharedOperationsApi.ts';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { kitchenForecastHandler } from './ml/forecastService.ts';
import { requestNvidiaJson, synthesizeNvidiaSpeech } from './nvidiaProvider.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '15mb' }));
app.post('/api/kitchen-forecast', kitchenForecastHandler);
app.get('/api/shared-operations',sharedOperationsHandler);
app.put('/api/shared-operations',sharedOperationsHandler);

app.post('/api/analyze-food', async (req, res) => {
  try {
    const { imageBase64, mimeType, notes } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      notes?: string;
    };

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({
        error: 'An image is required for photo analysis.',
      });
    }

    const cleanBase64 = imageBase64.includes(',')
      ? imageBase64.split(',')[1]
      : imageBase64;
    const safeMime =
      typeof mimeType === 'string' && mimeType.startsWith('image/')
        ? mimeType
        : 'image/jpeg';


    const promptText = `Analyze this surplus restaurant food photo from Bengaluru for Annapurna.
Identify:
1. Visible dishes (e.g., Steamed Rice, Dal Sambar, Vegetable Sabzi, Chapati Roti, Curd, Chutney).
2. Veg/non-veg dietary guess ("veg", "non-veg", or "mixed").
3. Estimated number of servings/people this food can serve (integer between 1 and 500).
4. Visible concerns ONLY related to visual inspection (e.g., "Uncovered vessel", "Surface appears dry", "Possible oil separation", "Mixed serving spoons", or empty array if visually tidy).
5. Confidence percentage (0-100).

CRITICAL SAFETY RULE: You MUST NEVER declare food safe or unsafe to eat based on a photograph. Safety is determined strictly by cooked time, temperature, and sensor telemetry.
${notes ? `Kitchen note: ${String(notes).slice(0, 300)}` : ''}`;

    const rawText = await requestNvidiaJson({
      system: 'You are a careful food-rescue intake assistant for Bengaluru kitchens. You return structured JSON describing visible dishes, veg/non-veg guess, estimated servings, visible packaging or presentation concerns, and confidence. You NEVER claim food is microbiologically safe from a photo.',
      prompt: promptText,
      image: { mimeType: safeMime, base64: cleanBase64 },
      schema: {
          type: 'object',
          properties: {
            dishes: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of visible dishes identified in the photo.',
            },
            dietGuess: {
              type: 'string',
              description: 'One of: veg, non-veg, mixed',
              enum: ['veg', 'non-veg', 'mixed'],
            },
            estimatedServings: {
              type: 'integer',
              description: 'Estimated number of people this food can serve.',
            },
            visibleConcerns: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Strictly visual concerns observed (e.g., uncovered tray, condensation, surface drying). Never state that food is safe.',
            },
            confidence: {
              type: 'integer',
              description: 'Confidence score from 0 to 100.',
            },
          },
          required: [
            'dishes',
            'dietGuess',
            'estimatedServings',
            'visibleConcerns',
            'confidence',
          ],
        },
    });

    if (!rawText) {
      return res.status(502).json({
        error: 'AI returned an empty response. Please enter batch details manually.',
      });
    }

    const parsed = JSON.parse(rawText) as {
      dishes?: string[];
      dietGuess?: string;
      estimatedServings?: number;
      visibleConcerns?: string[];
      confidence?: number;
    };

    const normalizedDiet =
      parsed.dietGuess === 'non-veg' || parsed.dietGuess === 'mixed'
        ? parsed.dietGuess
        : 'veg';

    return res.json({
      dishes: Array.isArray(parsed.dishes) && parsed.dishes.length > 0
        ? parsed.dishes
        : ['Prepared Meal Tray'],
      dietGuess: normalizedDiet,
      estimatedServings: Math.max(1, Math.min(500, Number(parsed.estimatedServings) || 20)),
      visibleConcerns: Array.isArray(parsed.visibleConcerns) ? parsed.visibleConcerns : [],
      confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 75)),
      safetyDisclaimer:
        'Visual estimate only. Photo analysis cannot verify food safety—safety status is computed strictly from cooked time, temperature, and sensor readings.',
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Unable to analyze food photo right now.';
    console.error('[/api/analyze-food] error:', message);
    return res.status(500).json({
      error: message,
      fallbackAllowed: true,
    });
  }
});

app.post('/api/analyze-bill', async (req, res) => {
  try {
    const { imageBase64, mimeType, notes } = req.body as {
      imageBase64?: string;
      mimeType?: string;
      notes?: string;
    };

    if (!imageBase64 || typeof imageBase64 !== 'string') {
      return res.status(400).json({
        error: 'A POS bill, KOT, or invoice image is required.',
      });
    }

    const cleanBase64 = imageBase64.includes(',')
      ? imageBase64.split(',')[1]
      : imageBase64;
    const safeMime =
      typeof mimeType === 'string' && mimeType.startsWith('image/')
        ? mimeType
        : 'image/png';


    const promptText = `Extract structured line items and GST/tax metadata from this Indian restaurant POS bill, KOT slip, or catering challan for Annapurna surplus food transfer.
Return:
1. billNumber (e.g., KOT-8842 or INV-2041)
2. vendorName and vendorGstin (15-char Indian GSTIN if visible, else empty string)
3. billTimestamp (time or date-time printed on slip, if visible)
4. hsnSacCode (e.g., 996331 or 21069099; default 996331 if not printed)
5. lineItems: array of { dish, qty, rateInr, amountInr }
6. totalServingsEstimate (integer people/servings represented across dishes)
7. subtotalInr, taxInr, grandTotalInr (numeric INR amounts)
8. dietGuess ("veg", "non-veg", or "mixed")
9. foodCategoryGuess (one of: "South Indian Thali (Rice, Dal, Sabzi, Roti)", "Rice & Sambar", "Biryani / Pulav", "Non-Veg Curry & Rice", "Dry Sabzi & Chapati", "Curd Rice & Sides")
10. confidence (0-100)
${notes ? `Kitchen context: ${String(notes).slice(0, 200)}` : ''}`;

    const rawText = await requestNvidiaJson({
      system: 'You are a precise Indian restaurant POS bill & KOT OCR extractor. Parse printed or handwritten thermal slips into structured JSON with accurate dish quantities and INR values.',
      prompt: promptText,
      image: { mimeType: safeMime, base64: cleanBase64 },
      schema: {
          type: 'object',
          properties: {
            billNumber: { type: 'string' },
            vendorName: { type: 'string' },
            vendorGstin: { type: 'string' },
            billTimestamp: { type: 'string' },
            hsnSacCode: { type: 'string' },
            lineItems: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  dish: { type: 'string' },
                  qty: { type: 'integer' },
                  rateInr: { type: 'number' },
                  amountInr: { type: 'number' },
                },
                required: ['dish', 'qty', 'rateInr', 'amountInr'],
              },
            },
            totalServingsEstimate: { type: 'integer' },
            subtotalInr: { type: 'number' },
            taxInr: { type: 'number' },
            grandTotalInr: { type: 'number' },
            dietGuess: { type: 'string', enum: ['veg', 'non-veg', 'mixed'] },
            foodCategoryGuess: { type: 'string' },
            confidence: { type: 'integer' },
          },
          required: [
            'billNumber',
            'hsnSacCode',
            'lineItems',
            'totalServingsEstimate',
            'grandTotalInr',
            'dietGuess',
            'foodCategoryGuess',
            'confidence',
          ],
        },
    });

    if (!rawText) {
      return res.status(502).json({
        error: 'AI returned an empty bill extraction response.',
      });
    }

    const parsed = JSON.parse(rawText) as {
      billNumber?: string;
      vendorName?: string;
      vendorGstin?: string;
      billTimestamp?: string;
      hsnSacCode?: string;
      lineItems?: Array<{ dish?: string; qty?: number; rateInr?: number; amountInr?: number }>;
      totalServingsEstimate?: number;
      subtotalInr?: number;
      taxInr?: number;
      grandTotalInr?: number;
      dietGuess?: string;
      foodCategoryGuess?: string;
      confidence?: number;
    };

    const cleanItems = (Array.isArray(parsed.lineItems) ? parsed.lineItems : [])
      .map((item) => ({
        dish: String(item.dish || 'Prepared Surplus Dish').slice(0, 80),
        qty: Math.max(1, Math.round(Number(item.qty) || 10)),
        rateInr: Math.max(5, Math.round(Number(item.rateInr) || 60)),
        amountInr: Math.max(10, Math.round(Number(item.amountInr) || 600)),
      }))
      .slice(0, 12);

    const dietGuess =
      parsed.dietGuess === 'non-veg' || parsed.dietGuess === 'mixed'
        ? parsed.dietGuess
        : 'veg';

    return res.json({
      billNumber: String(parsed.billNumber || `KOT-${Date.now().toString().slice(-4)}`),
      vendorName: parsed.vendorName ? String(parsed.vendorName) : undefined,
      vendorGstin: parsed.vendorGstin ? String(parsed.vendorGstin) : undefined,
      billTimestamp: parsed.billTimestamp ? String(parsed.billTimestamp) : undefined,
      hsnSacCode: String(parsed.hsnSacCode || '996331'),
      lineItems: cleanItems,
      totalServingsEstimate: Math.max(1, Math.min(500, Number(parsed.totalServingsEstimate) || 30)),
      subtotalInr: Math.max(0, Number(parsed.subtotalInr) || 0),
      taxInr: Math.max(0, Number(parsed.taxInr) || 0),
      grandTotalInr: Math.max(0, Number(parsed.grandTotalInr) || 0),
      dietGuess,
      foodCategoryGuess: String(
        parsed.foodCategoryGuess || 'South Indian Thali (Rice, Dal, Sabzi, Roti)',
      ),
      confidence: Math.max(0, Math.min(100, Number(parsed.confidence) || 85)),
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Unable to parse POS bill image right now.';
    console.error('[/api/analyze-bill] error:', message);
    return res.status(500).json({
      error: message,
      fallbackAllowed: true,
    });
  }
});

app.post('/api/voice-assistant/tts', async (req, res) => {
  try {
    const { text, language } = req.body as { text?: string; language?: 'en' | 'hi' | 'kn' };
    const cleanText = String(text ?? '').trim().slice(0, 500);
    if (!cleanText) {
      return res.status(400).json({ error: 'Text is required for speech synthesis.' });
    }
    return res.json(await synthesizeNvidiaSpeech(cleanText, language));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'TTS unavailable.';
    console.warn('[/api/voice-assistant/tts] fallback:', message);
    return res.status(503).json({
      error: message,
      fallbackToBrowserTts: true,
    });
  }
});

app.post('/api/voice-assistant/parse', async (req, res) => {
  try {
    const { utterance, draft, language, todayIso } = req.body as {
      utterance?: string;
      draft?: Record<string, unknown>;
      language?: 'en' | 'hi' | 'kn';
      todayIso?: string;
    };
    const text = String(utterance ?? '').trim();
    if (!text) {
      return res.status(400).json({ error: 'Utterance is required.' });
    }
    const langName =
      language === 'hi'
        ? 'Hindi (warm respectful Indian tone, Devanagari script)'
        : language === 'kn'
          ? 'Kannada (warm respectful Bengaluru Kannada tone, Kannada script)'
          : 'Indian English (warm Bengaluru tone)';

    const raw = await requestNvidiaJson({
      system: `You are Annapurna's warm, friendly Indian kitchen voice assistant talking to a restaurant owner in ${langName}.
Today's date is ${todayIso || new Date().toISOString().slice(0, 10)}.
Extract any daily kitchen log fields from what the chef/owner spoke (which may be in spoken Kannada, Kanglish, Hindi, Hinglish, or English).
Fields:
- day (YYYY-MM-DD, must be strictly before today; "yesterday"/"kal"/"ninne" = 1 day before today)
- prepared (integer meals prepared)
- consumed (integer meals eaten/served)
- footfall (integer people/customers)
- rain_mm (number mm rainfall; 0 if no rain / dry)
- event_scale (number multiplier, 1 for normal day, 1.2 for mild rush, 1.35 for big festival)
- holiday (boolean)

Current draft state: ${JSON.stringify(draft ?? {})}.
Return JSON with:
1. "updates": only fields newly mentioned or clarified (omit unknown fields).
2. "reply": short, natural 1-2 sentence spoken response in ${langName} confirming what was understood and politely asking for the NEXT missing field (or confirming all 7 fields are ready to save). Keep it conversational like talking on a call with an Indian chef.`,
      prompt: text,
      schema: {
          type: 'object',
          properties: {
            updates: {
              type: 'object',
              properties: {
                day: { type: 'string' },
                prepared: { type: 'integer' },
                consumed: { type: 'integer' },
                footfall: { type: 'integer' },
                rain_mm: { type: 'number' },
                event_scale: { type: 'number' },
                holiday: { type: 'boolean' },
              },
            },
            reply: { type: 'string' },
          },
          required: ['updates', 'reply'],
        },
    });

    const parsed = JSON.parse(raw || '{}') as {
      updates?: Record<string, unknown>;
      reply?: string;
    };
    return res.json({
      updates: parsed.updates ?? {},
      reply: parsed.reply ?? '',
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Voice assistant parse failed.';
    return res.status(503).json({ error: message, fallbackToLocal: true });
  }
});

// Bounded cache for explicit-consent public OpenStreetMap & Open-Meteo queries
const publicLookupCache = new Map<string, { expiresAt: number; payload: unknown }>();
let lastNominatimCallMs = 0;

function haversineKmServer(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = Math.PI / 180;
  const dLat = (bLat - aLat) * rad;
  const dLng = (bLng - aLng) * rad;
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(aLat * rad) * Math.cos(bLat * rad) * Math.sin(dLng / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.min(1, Math.sqrt(s)));
}

app.get('/api/places/search', async (req, res) => {
  try {
    if (req.query.consent !== 'true') {
      return res.status(400).json({ error: 'Explicit consent is required to search public map places.' });
    }
    const rawQ = String(req.query.q ?? '').trim();
    if (rawQ.length < 2) {
      return res.status(400).json({ error: 'Enter at least 2 characters to search.' });
    }
    const head = rawQ.split(',')[0].trim().toLowerCase();
    const spellingNorm = new Set([
      'hunusmaranahalli',
      'hunasmaranahalli',
      'hunusmaranahali',
      'hunusamaranahalli',
    ]);
    const normalizedQ = spellingNorm.has(head) ? 'Hunasamaranahalli' : rawQ;
    const cacheKey = `geocode:${normalizedQ.toLowerCase()}`;
    const cached = publicLookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json({ ...(cached.payload as object), cached: true });
    }

    const waitMs = Math.max(0, 1100 - (Date.now() - lastNominatimCallMs));
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    lastNominatimCallMs = Date.now();

    const params = new URLSearchParams({
      q: normalizedQ,
      format: 'jsonv2',
      limit: '5',
      countrycodes: 'in',
    });
    const upstream = await fetch(`https://nominatim.openstreetmap.org/search?${params.toString()}`, {
      headers: {
        'User-Agent': 'Annapurna/1.0 (Bengaluru Food Rescue)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!upstream.ok) {
      return res.status(503).json({
        error: 'Public map geocoder is temporarily unavailable. Use manual coordinates or retry.',
      });
    }
    const rows = (await upstream.json()) as Array<{ display_name?: string; lat?: string; lon?: string }>;
    const results = rows
      .map((row) => ({
        label: String(row.display_name ?? '').slice(0, 320),
        lat: Number(row.lat),
        lng: Number(row.lon),
      }))
      .filter(
        (r) =>
          Number.isFinite(r.lat) &&
          Number.isFinite(r.lng) &&
          r.lat >= -90 &&
          r.lat <= 90 &&
          r.lng >= -180 &&
          r.lng <= 180,
      );

    const payload = {
      results,
      queryUsed: normalizedQ,
      originalQuery: rawQ,
      attribution: '© OpenStreetMap contributors; Nominatim.',
    };
    if (publicLookupCache.size >= 100) {
      const firstKey = publicLookupCache.keys().next().value;
      if (firstKey) publicLookupCache.delete(firstKey);
    }
    publicLookupCache.set(cacheKey, { expiresAt: Date.now() + 86400 * 1000, payload });
    return res.json({ ...payload, cached: false });
  } catch {
    return res.status(503).json({
      error: 'Could not reach public OpenStreetMap geocoder. Retry or select a Bengaluru zone.',
    });
  }
});

app.get('/api/places/nearby', async (req, res) => {
  try {
    if (req.query.consent !== 'true') {
      return res.status(400).json({ error: 'Explicit consent is required to query nearby OpenStreetMap places.' });
    }
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const radiusKm = Math.max(1, Math.min(10, Number(req.query.radius_km) || 3));
    const category = req.query.category === 'shelters' ? 'shelters' : 'restaurants';

    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Valid latitude and longitude are required.' });
    }

    const cacheKey = `nearby:${lat.toFixed(4)}:${lng.toFixed(4)}:${radiusKm}:${category}`;
    const cached = publicLookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return res.json({ ...(cached.payload as object), cached: true });
    }

    const filterTag =
      category === 'restaurants'
        ? '["amenity"~"^(restaurant|cafe|fast_food|food_court)$"]'
        : '["social_facility"~"^(shelter|food_bank|group_home)$"]';
    const overpassQuery = `[out:json][timeout:15];nwr(around:${Math.round(radiusKm * 1000)},${lat.toFixed(6)},${lng.toFixed(6)})${filterTag};out center tags 60;`;

    const endpoints = [
      'https://overpass-api.de/api/interpreter',
      'https://overpass.kumi.systems/api/interpreter',
    ];

    type OverpassElement = {
      type?: string;
      id?: number;
      lat?: number;
      lon?: number;
      center?: { lat?: number; lon?: number };
      tags?: Record<string, string>;
    };
    let elements: OverpassElement[] | null = null;
    let usedProvider = '';

    for (const endpoint of endpoints) {
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'User-Agent': 'Annapurna/1.0 (Bengaluru Food Rescue)',
            Accept: 'application/json',
          },
          body: new URLSearchParams({ data: overpassQuery }).toString(),
          signal: AbortSignal.timeout(10000),
        });
        if (!resp.ok) continue;
        const json = (await resp.json()) as { elements?: OverpassElement[] };
        if (Array.isArray(json.elements)) {
          elements = json.elements;
          usedProvider = endpoint;
          break;
        }
      } catch {
        continue;
      }
    }

    if (!elements) {
      return res.status(503).json({
        error: 'Public OpenStreetMap Overpass services are busy right now. Please retry shortly.',
      });
    }

    const results = elements
      .map((row) => {
        const pLat = Number(row.center?.lat ?? row.lat);
        const pLng = Number(row.center?.lon ?? row.lon);
        if (!Number.isFinite(pLat) || !Number.isFinite(pLng)) return null;
        const dist = haversineKmServer(lat, lng, pLat, pLng);
        if (dist > radiusKm) return null;
        const tags = row.tags ?? {};
        const address = ['addr:street', 'addr:suburb', 'addr:city']
          .map((k) => tags[k])
          .filter(Boolean)
          .join(', ');
        return {
          name: String(tags.name || 'Unnamed mapped place').slice(0, 140),
          lat: pLat,
          lng: pLng,
          distanceKm: Number(dist.toFixed(2)),
          category: String(tags.amenity || tags.social_facility || category),
          address,
          osmUrl: `https://www.openstreetmap.org/${row.type || 'node'}/${row.id || 0}`,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null)
      .sort((a, b) => a.distanceKm - b.distanceKm);

    const payload = {
      provider: usedProvider,
      results,
      attribution: '© OpenStreetMap contributors · Unverified leads, not confirmed partners.',
    };
    if (publicLookupCache.size >= 100) {
      const firstKey = publicLookupCache.keys().next().value;
      if (firstKey) publicLookupCache.delete(firstKey);
    }
    publicLookupCache.set(cacheKey, { expiresAt: Date.now() + 900 * 1000, payload });
    return res.json({ ...payload, cached: false });
  } catch {
    return res.status(503).json({ error: 'Unable to query nearby places right now.' });
  }
});

function describeWmoWeatherCode(code?: number): string {
  if (typeof code !== 'number' || !Number.isFinite(code)) return 'Partly cloudy';
  if (code === 0) return 'Clear sky';
  if (code >= 1 && code <= 3) return 'Partly cloudy';
  if (code === 45 || code === 48) return 'Misty / Foggy';
  if (code >= 51 && code <= 57) return 'Light drizzle';
  if ((code >= 61 && code <= 67) || (code >= 80 && code <= 82)) return 'Rain showers';
  if (code >= 95) return 'Thunderstorm';
  return 'Partly cloudy';
}

async function fetchLiveClimateSnapshot(lat: number, lng: number, day: string) {
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lng.toFixed(4),
    current: 'temperature_2m,relative_humidity_2m,precipitation,weather_code',
    daily: 'precipitation_sum',
    timezone: 'Asia/Kolkata',
    start_date: day,
    end_date: day,
  });
  const resp = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!resp.ok) {
    throw new Error('Weather provider unavailable.');
  }
  const data = (await resp.json()) as {
    current?: {
      temperature_2m?: number;
      relative_humidity_2m?: number;
      precipitation?: number;
      weather_code?: number;
    };
    daily?: { time?: string[]; precipitation_sum?: number[] };
    timezone?: string;
  };
  const dailyRain = data.daily?.precipitation_sum?.[0];
  const currentRain = data.current?.precipitation;
  const rainVal =
    typeof dailyRain === 'number' && Number.isFinite(dailyRain)
      ? dailyRain
      : typeof currentRain === 'number' && Number.isFinite(currentRain)
        ? currentRain
        : null;
  if (rainVal === null) {
    throw new Error('No rainfall forecast returned for that date.');
  }
  const tempVal =
    typeof data.current?.temperature_2m === 'number' &&
    Number.isFinite(data.current.temperature_2m)
      ? Number(data.current.temperature_2m.toFixed(1))
      : undefined;
  const humidityVal =
    typeof data.current?.relative_humidity_2m === 'number' &&
    Number.isFinite(data.current.relative_humidity_2m)
      ? Math.round(data.current.relative_humidity_2m)
      : undefined;
  const weatherCode = data.current?.weather_code;
  return {
    day,
    rain_mm: Number(rainVal.toFixed(1)),
    temperature_c: tempVal,
    humidity_pct: humidityVal,
    weather_code: weatherCode,
    condition_label: describeWmoWeatherCode(weatherCode),
    source: `Open-Meteo · ${data.timezone || 'Asia/Kolkata'}`,
  };
}

app.get('/api/weather', async (req, res) => {
  try {
    const lat = Number(req.query.lat) || 12.941;
    const lng = Number(req.query.lng) || 77.573;
    const day = String(req.query.day ?? new Date().toISOString().slice(0, 10));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      return res.status(400).json({ error: 'Valid YYYY-MM-DD date required.' });
    }
    const snapshot = await fetchLiveClimateSnapshot(lat, lng, day);
    return res.json(snapshot);
  } catch {
    return res.status(503).json({ error: 'Weather lookup timed out. Enter rainfall manually.' });
  }
});

app.post('/api/admin-brain/plan', async (req, res) => {
  try {
    const {
      areaLabel,
      hubLocation,
      adminDirective,
      climateContext,
      supplySummary,
      demandSummary,
      nearestCentreMatrix,
      hubAndKitchenSupply,
      openRequests,
      eligiblePairs,
      kitchens,
      drivers,
    } = req.body as {
      areaLabel?: string;
      hubLocation?: { lat?: number; lng?: number };
      adminDirective?: string;
      climateContext?: {
        temperatureC?: number;
        rainMm?: number;
        humidityPct?: number;
        conditionLabel?: string;
        weatherSource?: string;
        trafficDelayFactor?: number;
      };
      supplySummary?: unknown;
      demandSummary?: unknown;
      nearestCentreMatrix?: unknown[];
      hubAndKitchenSupply?: unknown[];
      openRequests?: unknown[];
      eligiblePairs?: unknown[];
      kitchens?: unknown[];
      drivers?: unknown[];
    };

    if (!Array.isArray(openRequests) || openRequests.length === 0) {
      return res.status(400).json({
        error: 'No open shelter or centre requests to plan for right now.',
      });
    }

    // Resolve live Bengaluru climate context if client did not already supply a fresh snapshot
    let resolvedClimate = climateContext && typeof climateContext.temperatureC === 'number'
      ? {
          temperatureC: Number(climateContext.temperatureC),
          rainMm: Number(climateContext.rainMm ?? 0),
          humidityPct:
            typeof climateContext.humidityPct === 'number'
              ? climateContext.humidityPct
              : undefined,
          conditionLabel: String(climateContext.conditionLabel || 'Partly cloudy'),
          weatherSource: String(climateContext.weatherSource || 'Open-Meteo · Asia/Kolkata'),
          trafficDelayFactor:
            Number(climateContext.rainMm ?? 0) >= 5
              ? 1.3
              : Number(climateContext.rainMm ?? 0) >= 1
                ? 1.15
                : 1.0,
        }
      : null;

    if (!resolvedClimate) {
      try {
        const lat = Number(hubLocation?.lat) || 12.9415;
        const lng = Number(hubLocation?.lng) || 77.5742;
        const today = new Date().toISOString().slice(0, 10);
        const live = await fetchLiveClimateSnapshot(lat, lng, today);
        resolvedClimate = {
          temperatureC: live.temperature_c ?? 26,
          rainMm: live.rain_mm,
          humidityPct: live.humidity_pct,
          conditionLabel: live.condition_label,
          weatherSource: live.source,
          trafficDelayFactor:
            live.rain_mm >= 5 ? 1.3 : live.rain_mm >= 1 ? 1.15 : 1.0,
        };
      } catch {
        resolvedClimate = {
          temperatureC: 26,
          rainMm: 0,
          humidityPct: 60,
          conditionLabel: 'Ambient fallback (weather API unavailable)',
          weatherSource: 'Zone ambient baseline',
          trafficDelayFactor: 1.0,
        };
      }
    }


    const promptText = `You are the Central AI Food Allocation & Route Planning Brain for Annapurna in ${areaLabel || 'Bengaluru'}.
Autonomously solve all operational complexity across 6 platform parameters and produce a complete dispatch + multi-leg route plan for the human Admin to review and confirm.

6 PLATFORM PARAMETERS TO REASON OVER TOGETHER:
1. FOOD SUPPLY POOL: Verified stock already inside Zone Hub + freshly confirmed kitchen/event surplus (see SUPPLY_SUMMARY and HUB_AND_KITCHEN_SUPPLY).
2. SHELTER DEMAND & URGENCY: Open shelter requests, remaining servings needed, urgency tiers, and supply-vs-demand gaps (see DEMAND_SUMMARY and OPEN_SHELTER_REQUESTS).
3. NEAREST CENTRES & ROAD DISTANCES: Road distances and ETAs from each kitchen/hub to shelters (see NEAREST_CENTRE_MATRIX and ELIGIBLE_SAFE_PAIRS).
4. LIVE CLIMATE & THERMAL/TRAFFIC IMPACT: ${JSON.stringify(resolvedClimate)}.
   - Factor rainfall into trafficDelayFactor (${resolvedClimate.trafficDelayFactor}x travel time) and covered-vehicle choice (prefer Van or Auto when raining >= 1 mm; avoid long exposed trips for open bikes).
   - Factor ambient temperature (${resolvedClimate.temperatureC}C) into direct-vs-hub urgency (warmer/humid weather shortens safe transit margin).
5. FOOD SAFETY & ALLERGEN RULES: Respect safeTimeLeftMinutes, never exceed 240 danger minutes at arrival, and only allocate pairs verified in ELIGIBLE_SAFE_PAIRS.
6. DELIVERY PARTNER SELECTION & ROUTE PLANNING: Choose the optimal driverId from DRIVERS based on availability ("Available" first), lowest activeJobsCount, vehicle suitability (Van/Auto for bulk >=40 servings or rain; Scooter/Bike for nimble <=35 servings), and shortest nearestPickupKm. Provide explicit leg-by-leg routeSteps for every allocation.

STRICT RULES:
1. NEVER exceed a batch's freeServings or a request's remainingNeed.
2. Only pick (batchId, requestId) pairs that appear in ELIGIBLE_SAFE_PAIRS.
3. Prioritize:
   a) Verified stock already at the Zone Hub (atHub = true),
   b) Shortest safeTimeLeftMinutes (prevent spoilage before food ages out),
   c) High-urgency shelter requests (high -> medium -> normal) & nearest centres.
4. Set routeMode for each allocation strictly to one of the valid modes in ELIGIBLE_SAFE_PAIRS ("direct" or "via-hub").
5. ONLY propose direct kitchenRequests (targeting registered KITCHENS) when total open shelter demand exceeds safe eligible supply or a diet/urgency shortfall remains.
6. Return parameterFactors containing 6 concise summaries (one each for supply, demand, distance, climate, safety, fleet).
7. Admin will REVIEW and CONFIRM every item before anything executes.
${adminDirective ? `\nADMIN DIRECTIVE: ${String(adminDirective).slice(0, 400)}` : ''}

SUPPLY_SUMMARY:
${JSON.stringify(supplySummary ?? {})}

DEMAND_SUMMARY:
${JSON.stringify(demandSummary ?? {})}

NEAREST_CENTRE_MATRIX:
${JSON.stringify(nearestCentreMatrix ?? [])}

HUB_AND_KITCHEN_SUPPLY:
${JSON.stringify(hubAndKitchenSupply ?? [])}

OPEN_SHELTER_REQUESTS:
${JSON.stringify(openRequests ?? [])}

ELIGIBLE_SAFE_PAIRS:
${JSON.stringify(eligiblePairs ?? [])}

KITCHENS:
${JSON.stringify(kitchens ?? [])}

DRIVERS:
${JSON.stringify(drivers ?? [])}`;

    const rawText = await requestNvidiaJson({
      system: 'You are the Annapurna Central 6-Parameter Allocation & Route Brain. Return strictly valid JSON matching the schema with explicit routeSteps, climateAndSafetyNote, and parameterFactors for final Admin confirmation.',
      prompt: promptText,
      schema: {
          type: 'object',
          properties: {
            strategySummary: { type: 'string' },
            unmetNotes: { type: 'string' },
            parameterFactors: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  label: { type: 'string' },
                  summary: { type: 'string' },
                },
                required: ['key', 'label', 'summary'],
              },
            },
            allocations: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  batchId: { type: 'string' },
                  requestId: { type: 'string' },
                  servings: { type: 'integer' },
                  routeMode: { type: 'string' },
                  driverId: { type: 'string' },
                  priority: { type: 'string' },
                  routeSteps: { type: 'string' },
                  climateAndSafetyNote: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: [
                  'batchId',
                  'requestId',
                  'servings',
                  'routeMode',
                  'priority',
                  'routeSteps',
                  'climateAndSafetyNote',
                  'reason',
                ],
              },
            },
            kitchenRequests: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  restaurantId: { type: 'string' },
                  servings: { type: 'integer' },
                  diet: { type: 'string' },
                  targetRequestId: { type: 'string' },
                  dispatchMode: { type: 'string' },
                  dishPreference: { type: 'string' },
                  reason: { type: 'string' },
                },
                required: [
                  'restaurantId',
                  'servings',
                  'diet',
                  'dispatchMode',
                  'dishPreference',
                  'reason',
                ],
              },
            },
          },
          required: [
            'strategySummary',
            'unmetNotes',
            'parameterFactors',
            'allocations',
            'kitchenRequests',
          ],
        },
      maxTokens: 8192,
    });

    if (!rawText) {
      return res.status(502).json({
        error: 'AI Allocation Brain returned an empty plan. Retry or use Manual Control.',
      });
    }

    const parsed = JSON.parse(rawText) as {
      strategySummary?: string;
      unmetNotes?: string;
      parameterFactors?: Array<{
        key?: string;
        label?: string;
        summary?: string;
      }>;
      allocations?: Array<{
        batchId?: string;
        requestId?: string;
        servings?: number;
        routeMode?: string;
        driverId?: string;
        priority?: string;
        routeSteps?: string;
        climateAndSafetyNote?: string;
        reason?: string;
      }>;
      kitchenRequests?: Array<{
        restaurantId?: string;
        servings?: number;
        diet?: string;
        targetRequestId?: string;
        dispatchMode?: string;
        dishPreference?: string;
        reason?: string;
      }>;
    };

    return res.json({
      climateContext: resolvedClimate,
      parameterFactors: Array.isArray(parsed.parameterFactors)
        ? parsed.parameterFactors
        : [],
      strategySummary: String(
        parsed.strategySummary ||
          'Prioritized Zone Hub verified stock, live climate safety, nearest shelters, and optimal fleet routing.',
      ),
      unmetNotes: String(parsed.unmetNotes || ''),
      allocations: Array.isArray(parsed.allocations) ? parsed.allocations : [],
      kitchenRequests: Array.isArray(parsed.kitchenRequests)
        ? parsed.kitchenRequests
        : [],
    });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Unable to generate AI allocation plan.';
    console.error('[/api/admin-brain/plan] error:', message);
    return res.status(500).json({ error: message });
  }
});

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

async function startServer() {
  const port = Number(process.env.PORT) || 3000;
  const isProd = process.env.NODE_ENV === 'production';

  app.get('/sw.js', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    next();
  });

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`Annapurna server listening on http://0.0.0.0:${port}`);
  });
}

startServer();
