import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import type { AddressInfo } from 'node:net';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import express from 'express';
import session from 'express-session';
import App from '../src/App';
import { ConfirmAddress, SatellitePanel } from '../src/components/ConfirmAddress';
import { QuoteGate, firstInvalidGateField } from '../src/components/QuoteGate';
import { QuoteResult } from '../src/components/QuoteResult';
import { mapGestureHandling, mapsScriptUrl } from '../src/lib/quoteMap';
import {
  applyQuoteDocumentMode,
  bindQuoteFrameMessaging,
  clearQuoteDocumentMode,
  HEIGHT_MESSAGE_TYPE,
  LEAD_PARENT_ORIGINS,
  LEAD_SUBMITTED_MESSAGE,
  notifyParentHeight,
  notifyParentLeadSubmitted,
  notifyParentStep,
  parentTargets,
  PING_MESSAGE_TYPE,
  replyToParentPing,
  STEP_MESSAGE_TYPE,
} from '../src/quoteChrome';
import { COPY, failureForLead, PHONE_DISPLAY, usPhoneDigits as clientPhone } from '../src/quoteCopy';
import { ENV_EXAMPLE_API_KEY_PLACEHOLDER, JN_API_KEY_DUMMY } from './allowed-literals';
import { leadRouter } from '../server/routes/lead';
import { QUOTE_CUSTOMER_ERROR_STRINGS, QUOTE_NO_ROOF_DATA } from '../server/quoteCustomerCopy';
import { mountRoofRoutes } from '../server/mountRoof';
import { resetPublicDailyCapForTests } from '../server/publicDailyCap';
import { resetQuoteAccessForTests, usPhoneDigits as serverPhone } from '../server/services/quoteAccess';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

const BANNED = [
  /\bfree\b/i,
  /no pressure/i,
  /our crew/i,
  /our team/i,
  /\bbonded\b/i,
  /\bsolar\b/i,
  /\b2018\b/,
  /provisional/i,
  /555-1234/,
  /k&d roofing nc/i,
];

function bareKd(text: string): boolean {
  const normalized = text.replace(/&amp;/g, '&');
  return /k&d(?!\s+roofing\b)/i.test(normalized);
}

function bannedHits(text: string): string[] {
  const hits = BANNED.filter((pattern) => pattern.test(text)).map((pattern) => pattern.source);
  if (bareKd(text)) hits.push('bare K&D');
  return hits;
}

function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const CUSTOMER_FILES = [
  'index.html',
  'src/quote.css',
  'src/quoteCopy.ts',
  'src/quoteChrome.ts',
  'src/quoteIncludes.ts',
  'src/App.tsx',
  'src/components/AddressForm.tsx',
  'src/components/ConfirmAddress.tsx',
  'src/components/QuoteGate.tsx',
  'src/components/QuoteResult.tsx',
  'src/components/QuoteProgress.tsx',
  'src/components/QuoteShell.tsx',
  'src/components/TrustBar.tsx',
  'src/components/quoteIcons.tsx',
];

const saved = {
  solar: process.env.GOOGLE_SOLAR_API_KEY,
  browser: process.env.GOOGLE_MAPS_BROWSER_KEY,
  resend: process.env.RESEND_API_KEY,
  jn: process.env.JN_API_KEY,
  fetch: globalThis.fetch,
};

let originalFetch: typeof fetch;
const outbound: string[] = [];
let solarMode: 'ok' | 'missing' = 'ok';

function installFetchMock() {
  originalFetch = saved.fetch;
  outbound.length = 0;
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw);
    if (url.hostname === '127.0.0.1' || url.hostname === 'localhost') {
      return originalFetch(input, init);
    }
    outbound.push(url.hostname);
    if (url.hostname === 'app.jobnimbus.com' || url.hostname === 'api.resend.com') {
      throw new Error(`live lead delivery blocked: ${url.hostname}`);
    }
    if (url.hostname === 'solar.googleapis.com' && url.pathname === '/v1/buildingInsights:findClosest') {
      if (solarMode === 'missing') return new Response('{}', { status: 404 });
      return Response.json({
        imageryQuality: 'HIGH',
        solarPotential: {
          roofSegmentStats: [{
            pitchDegrees: 20,
            azimuthDegrees: 180,
            stats: { areaMeters2: 100 },
          }],
        },
      });
    }
    throw new Error(`blocked outbound ${url.hostname}${url.pathname}`);
  };
}

function gateApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  app.use(session({ secret: JN_API_KEY_DUMMY, resave: false, saveUninitialized: false }));
  mountRoofRoutes(app);
  app.use('/api/lead', leadRouter);
  return app;
}

async function withServer(fn: (base: string) => Promise<void>) {
  const server = gateApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  try {
    const { port } = server.address() as AddressInfo;
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

function renderAt(entry: string): string {
  return renderToStaticMarkup(
    createElement(MemoryRouter, { initialEntries: [entry] }, createElement(App)),
  );
}

const sampleQuote = {
  address: '123 Main St, Raleigh, NC',
  lat: 35.78,
  lng: -78.64,
  roofData: { totalAreaSqFt: 2400, segments: 4, avgPitchDegrees: 22, imageryQuality: 'HIGH' },
  quote: {
    roofSquares: 27.6,
    totalAreaSqFt: 2400,
    wasteFactor: 1.15,
    hdzEstimate: 18100,
    uhdzEstimate: 19800,
    lowEstimate: 18100,
    highEstimate: 19800,
    avgPitchDegrees: 22,
    pitchCategory: 'Standard',
    pitchOver12: 4.8,
    materialNote: 'Architectural shingles',
  },
};

before(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.JN_API_KEY;
  process.env.GOOGLE_SOLAR_API_KEY = JN_API_KEY_DUMMY;
  process.env.GOOGLE_MAPS_BROWSER_KEY = ENV_EXAMPLE_API_KEY_PLACEHOLDER;
});

beforeEach(() => {
  delete process.env.RESEND_API_KEY;
  delete process.env.JN_API_KEY;
  solarMode = 'ok';
  resetQuoteAccessForTests();
  resetPublicDailyCapForTests();
  installFetchMock();
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

after(() => {
  globalThis.fetch = saved.fetch;
  if (saved.solar === undefined) delete process.env.GOOGLE_SOLAR_API_KEY;
  else process.env.GOOGLE_SOLAR_API_KEY = saved.solar;
  if (saved.browser === undefined) delete process.env.GOOGLE_MAPS_BROWSER_KEY;
  else process.env.GOOGLE_MAPS_BROWSER_KEY = saved.browser;
  if (saved.resend === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = saved.resend;
  if (saved.jn === undefined) delete process.env.JN_API_KEY;
  else process.env.JN_API_KEY = saved.jn;
});

describe('customer quote funnel', { concurrency: false }, () => {
  it('hides prices until quote-lead and reveals a single HDZ and UHDZ total after', async () => {
    await withServer(async (base) => {
      const quoteRes = await fetch(`${base}/api/roof/quote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.40' },
        body: JSON.stringify({ lat: 35.78, lng: -78.64 }),
      });
      const quoteText = await quoteRes.text();
      assert.equal(quoteRes.status, 200);
      assert.equal(quoteRes.headers.get('cache-control'), 'no-store');
      const progress = JSON.parse(quoteText) as { quoteId: string };
      assert.deepEqual(Object.keys(progress), ['quoteId']);
      assert.equal(quoteText.includes('hdzEstimate'), false);
      assert.equal(quoteText.includes('totalAreaSqFt'), false);
      assert.deepEqual(numbersIn(progress), []);

      const leadBody = {
        quoteId: progress.quoteId,
        name: 'Jane Smith',
        email: 'jane@example.com',
        phone: '(919) 555-0134',
        address: '123 Main St, Raleigh, NC',
      };
      const leadRes = await fetch(`${base}/api/roof/quote-lead`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.40' },
        body: JSON.stringify(leadBody),
      });
      const leadText = await leadRes.text();
      assert.equal(leadRes.status, 200, leadText);
      const revealed = JSON.parse(leadText) as {
        leadCreated: boolean;
        token: string;
        quote: { hdzEstimate: number; uhdzEstimate: number; hdzPricePerSquare?: number };
        roofData: { totalAreaSqFt: number };
      };
      assert.equal(revealed.leadCreated, true);
      assert.equal(typeof revealed.token, 'string');
      assert.equal(typeof revealed.quote.hdzEstimate, 'number');
      assert.ok(revealed.quote.uhdzEstimate > revealed.quote.hdzEstimate);
      assert.equal(revealed.quote.hdzPricePerSquare, undefined);
      assert.ok(revealed.roofData.totalAreaSqFt > 0);
      assert.deepEqual(numbersIn(progress), []);
      assert.deepEqual(outbound, ['solar.googleapis.com']);

      const again = await fetch(`${base}/api/roof/quote-lead`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.41' },
        body: JSON.stringify(leadBody),
      });
      const againBody = await again.json() as { leadCreated: boolean; quote: { hdzEstimate: number } };
      assert.equal(again.status, 200);
      assert.equal(againBody.leadCreated, false);
      assert.equal(againBody.quote.hdzEstimate, revealed.quote.hdzEstimate);
      assert.deepEqual(outbound, ['solar.googleapis.com']);

      const reveal = await fetch(`${base}/api/roof/quote-reveal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.42' },
        body: JSON.stringify({ token: revealed.token }),
      });
      const revealBody = await reveal.json() as { quote: { hdzEstimate: number }; leadCreated: boolean };
      assert.equal(reveal.status, 200);
      assert.equal(revealBody.quote.hdzEstimate, revealed.quote.hdzEstimate);
      assert.equal(revealBody.leadCreated, false);

      const rejectedToken = ['not', 'a', 'token'].join('-');
      const denied = await fetch(`${base}/api/roof/quote-reveal`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.43' },
        body: JSON.stringify({ token: rejectedToken }),
      });
      const deniedText = await denied.text();
      assert.equal(denied.status, 401);
      assert.equal(deniedText.includes('hdzEstimate'), false);
      assert.equal(deniedText.includes(String(revealed.quote.hdzEstimate)), false);
    });
  });

  it('maps a missing roof to a code and keeps the banned word out of the server string', async () => {
    solarMode = 'missing';
    await withServer(async (base) => {
      const res = await fetch(`${base}/api/roof/quote`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.44' },
        body: JSON.stringify({ lat: 35.78, lng: -78.64 }),
      });
      const body = await res.json() as { error: string; code: string };
      assert.equal(res.status, 404);
      assert.equal(body.code, 'no_roof_data');
      assert.equal(body.error, QUOTE_NO_ROOF_DATA);
      assert.deepEqual(bannedHits(body.error), []);
      assert.equal(/free/i.test(fs.readFileSync(path.join(root, 'server/routes/roof.ts'), 'utf8')), false);
    });
  });

  it('scans customer quote copy and server quote errors for banned words', () => {
    for (const sentence of QUOTE_CUSTOMER_ERROR_STRINGS) {
      assert.deepEqual(bannedHits(sentence), [], sentence);
    }
    for (const sentence of Object.values(COPY)) {
      assert.deepEqual(bannedHits(sentence), [], sentence);
    }
    for (const file of CUSTOMER_FILES) {
      const source = stripComments(fs.readFileSync(path.join(root, file), 'utf8'));
      assert.deepEqual(bannedHits(source), [], file);
      assert.equal(/financing/i.test(source), false, file);
      assert.equal(/greensky/i.test(source), false, file);
    }
    const css = fs.readFileSync(path.join(root, 'src/quote.css'), 'utf8');
    const embed = css.match(/html\.kq-embed,\s*body\.kq-embed\s*\{[^}]+\}/);
    assert.ok(embed);
    assert.match(embed[0], /margin:\s*0/);
    assert.match(embed[0], /overflow:\s*hidden/);
    assert.equal(/min-height:\s*100vh/.test(embed[0]), false);
    assert.equal(/min-height:\s*100vh/.test(css), false);
    const fallbackRule = css.match(/\.kq-map__fallback\s*\{[^}]+\}/);
    const pinRule = css.match(/\.kq-map__pin\s*\{[^}]+\}/);
    assert.ok(fallbackRule);
    assert.ok(pinRule);
    assert.match(fallbackRule[0], /flex-direction:\s*column/);
    assert.match(pinRule[0], /width:\s*32px/);
    assert.match(pinRule[0], /height:\s*32px/);
    assert.match(pinRule[0], /flex-shrink:\s*0/);
    assert.equal(mapsScriptUrl('abc').includes('places'), false);
    assert.equal(mapsScriptUrl('abc').includes('autocomplete'), false);
    assert.equal(mapGestureHandling(true), 'cooperative');
    assert.equal(mapGestureHandling(false), 'greedy');
    assert.equal(clientPhone('(919) 555-0134'), serverPhone('(919) 555-0134'));
    assert.equal(clientPhone('555-1234'), null);
    assert.equal(failureForLead(400, 'session_expired'), 'session_expired');
    assert.equal(failureForLead(500, 'Please call us for a free estimate!'), 'estimate_failed');
    assert.equal(firstInvalidGateField({ email: 'Please enter a valid email.' }), 'email');
  });

  it('renders /quote and /quote?embed=1 without staff chrome', () => {
    const standalone = renderAt('/quote');
    const embed = renderAt('/quote?embed=1');
    for (const html of [standalone, embed]) {
      assert.equal(html.includes('Inspection Tool'), false);
      assert.equal(html.includes('Logout'), false);
      assert.equal(html.includes('>Dashboard<'), false);
      assert.equal(html.includes('href="/inspect"'), false);
      assert.equal(html.includes('href="/login"'), false);
      assert.equal(html.includes('href="/"'), false);
      assert.equal(html.includes('>Login<'), false);
      assert.deepEqual(bannedHits(html), []);
    }
    assert.equal(standalone.includes('kq--standalone'), true);
    assert.equal(standalone.includes('<h1'), true);
    assert.equal(standalone.includes(COPY.step1Title), true);
    assert.equal(standalone.includes('tel:+19199774074'), true);
    assert.equal(standalone.includes('License #L.101285'), true);
    assert.equal(standalone.includes('alt="K&amp;D Roofing"') || standalone.includes('alt="K&D Roofing"'), true);
    assert.equal(embed.includes('kq--embed'), true);
    assert.equal(embed.includes('<h1'), false);
    assert.equal(embed.includes('<h2'), true);
    assert.equal(embed.includes(COPY.step1Title), true);
    assert.equal(embed.includes('License #L.101285'), false);
    assert.equal(embed.includes('Serving North Carolina'), false);
    assert.equal(embed.includes('Quote progress'), true);
    assert.equal(embed.includes(COPY.seeEstimate), true);
    assert.equal(embed.includes('Veteran-owned'), true);

    const gate = renderToStaticMarkup(createElement(QuoteGate, {
      address: '123 Main St, Raleigh, NC',
      submitting: false,
      serverProblem: '',
      titleTag: 'h2',
      onSubmit() {},
      onChangeAddress() {},
      onConfirmAgain() {},
    }));
    assert.equal(gate.includes(COPY.lockedPrice), true);
    assert.equal(gate.includes('aria-hidden="true"'), true);
    assert.equal(gate.includes('Property Address'), false);
    assert.equal(gate.includes('555-0134'), true);
    assert.equal(gate.includes('privacy-policy'), true);
    assert.equal(gate.includes('target="_blank"'), true);
    assert.deepEqual(bannedHits(gate), []);

    const result = renderToStaticMarkup(createElement(QuoteResult, {
      data: sampleQuote,
      titleTag: 'h2',
      onStartOver() {},
    }));
    assert.equal(result.includes('$18,100'), true);
    assert.equal(result.includes('$19,800'), true);
    assert.equal(/\$[\d,]+\s*[–—-]\s*\$/.test(result), false);
    assert.equal(result.includes('Preliminary satellite measurement'), true);
    assert.equal(result.includes('Upgrade'), true);
    assert.equal(result.includes('https://kanddroofingnc.com/contact'), true);
    assert.equal(result.includes('provisional'), false);
    assert.equal(result.includes('Call K') && result.includes(PHONE_DISPLAY), true);
    assert.equal(/financing/i.test(result), false);
    assert.equal(/greensky/i.test(result), false);
    assert.deepEqual(bannedHits(result), []);

    const interactive = renderToStaticMarkup(createElement(ConfirmAddress, {
      address: '123 Main St, Raleigh, NC',
      lat: 35.78,
      lng: -78.64,
      measuring: false,
      problem: '',
      titleTag: 'h2',
      onConfirm() {},
      onEditAddress() {},
      onTryAnother() {},
    }));
    assert.equal(interactive.includes('data-map-state="interactive"'), true);
    assert.equal(interactive.includes(COPY.dragPin), true);
    assert.equal(interactive.includes(COPY.mapUnavailable), false);

    const fallback = renderToStaticMarkup(createElement(SatellitePanel, {
      unavailable: true,
      pinDragged: false,
      measuring: false,
      showSkeleton: false,
    }));
    assert.equal(fallback.includes('data-map-state="fallback"'), true);
    assert.equal(fallback.includes('available right now'), true);
    assert.equal(fallback.includes(COPY.dragPin), false);
    assert.equal(fallback.includes('Pin moved'), false);
    assert.equal(fallback.includes('width="32"'), true);
    assert.equal(fallback.includes('height="32"'), true);
    assert.equal(fallback.includes('kq-map__pin'), true);
    assert.equal(fallback.includes('kq-map__fallback'), true);
  });

  it('posts height, answers ping, and reports a new lead only while framed', async () => {
    const posts: { message: unknown; origin: string }[] = [];
    const parent = {
      postMessage(message: unknown, origin: string) {
        posts.push({ message, origin });
      },
    };
    const listeners = new Map<string, Array<(event: unknown) => void>>();
    const frame = {
      top: { id: 'parent-window' },
      self: { id: 'child-window' },
      parent,
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = listeners.get(type) ?? [];
        list.push(fn);
        listeners.set(type, list);
      },
      removeEventListener(type: string, fn: (event: unknown) => void) {
        listeners.set(type, (listeners.get(type) ?? []).filter((item) => item !== fn));
      },
    };
    const rootEl = { scrollHeight: 640, classList: classList() };
    const bodyEl = { classList: classList() };
    const previousWindow = globalThis.window;
    const previousDocument = globalThis.document;
    const previousObserver = globalThis.ResizeObserver;
    const observers: Array<{ callback: () => void; disconnected: boolean }> = [];
    class FakeObserver {
      callback: () => void;
      disconnected = false;
      constructor(callback: () => void) {
        this.callback = callback;
        observers.push(this);
      }
      observe() {}
      disconnect() { this.disconnected = true; }
    }
    Object.assign(globalThis, {
      window: frame,
      document: {
        documentElement: rootEl,
        body: bodyEl,
        getElementById() { return null; },
        fonts: { ready: Promise.resolve() },
      },
      ResizeObserver: FakeObserver,
    });

    try {
      assert.equal(parentTargets().includes('*'), false);
      assert.deepEqual(parentTargets(), [...LEAD_PARENT_ORIGINS]);
      const unbind = bindQuoteFrameMessaging();
      assert.equal(posts.length, LEAD_PARENT_ORIGINS.length);
      assert.deepEqual(posts[0], { message: { type: HEIGHT_MESSAGE_TYPE, height: 640 }, origin: LEAD_PARENT_ORIGINS[0] });
      await Promise.resolve();
      await Promise.resolve();
      const afterFonts = posts.length;
      assert.ok(afterFonts > LEAD_PARENT_ORIGINS.length);

      rootEl.scrollHeight = 880;
      observers[0].callback();
      assert.equal((posts.at(-1)?.message as { height: number }).height, 880);

      const onMessage = listeners.get('message')?.[0];
      assert.ok(onMessage);
      const beforeEvil = posts.length;
      onMessage?.({ origin: 'https://evil.example', source: parent, data: { type: PING_MESSAGE_TYPE } });
      onMessage?.({ origin: 'https://kanddroofingnc.com', source: { not: 'parent' }, data: { type: PING_MESSAGE_TYPE } });
      assert.equal(posts.length, beforeEvil);
      const beforePing = posts.length;
      const handled = replyToParentPing(
        { origin: 'https://kanddroofingnc.com', source: parent, data: { type: PING_MESSAGE_TYPE } },
        880,
        parent,
      );
      assert.equal(handled, true);
      assert.deepEqual(posts.at(-1), {
        message: { type: HEIGHT_MESSAGE_TYPE, height: 880 },
        origin: 'https://kanddroofingnc.com',
      });
      assert.ok(posts.length > beforePing);
      assert.equal(posts.some((entry) => entry.origin === '*'), false);

      notifyParentStep('gate');
      assert.deepEqual(posts.at(-1)?.message, { type: STEP_MESSAGE_TYPE, step: 'gate' });
      notifyParentLeadSubmitted();
      assert.deepEqual(posts.at(-1)?.message, LEAD_SUBMITTED_MESSAGE);

      applyQuoteDocumentMode(true);
      assert.equal(rootEl.classList.contains('kq-embed'), true);
      assert.equal(bodyEl.classList.contains('kq-embed'), true);
      assert.equal(rootEl.classList.contains('kq-standalone'), false);
      clearQuoteDocumentMode();
      assert.equal(rootEl.classList.contains('kq-embed'), false);

      unbind();
      assert.equal(observers[0].disconnected, true);

      frame.top = frame.self;
      const count = posts.length;
      notifyParentHeight(100);
      notifyParentLeadSubmitted();
      assert.equal(posts.length, count);
    } finally {
      Object.assign(globalThis, {
        window: previousWindow,
        document: previousDocument,
        ResizeObserver: previousObserver,
      });
    }
  });
});

function numbersIn(value: unknown, found: number[] = []): number[] {
  if (typeof value === 'number') found.push(value);
  else if (Array.isArray(value)) value.forEach((item) => numbersIn(item, found));
  else if (value && typeof value === 'object') Object.values(value).forEach((item) => numbersIn(item, found));
  return found;
}

function classList() {
  const names = new Set<string>();
  return {
    contains: (name: string) => names.has(name),
    toggle(name: string, on: boolean) { if (on) names.add(name); else names.delete(name); },
    add(...items: string[]) { items.forEach((name) => names.add(name)); },
    remove(...items: string[]) { items.forEach((name) => names.delete(name)); },
  };
}
