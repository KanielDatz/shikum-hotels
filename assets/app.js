/**
 * Shikum Hotels Community Map — Frontend Application (ES Module)
 *
 * Modes:
 * 1. Cloud Firebase Mode (when Vercel /api/public-config or local firebase/firebase-config.js provides Firebase config):
 *    - Google Sign-In via Firebase Auth
 *    - Zero-PHI community gatekeeper via POST /api/verify-member (sets users/{uid}.verified = true)
 *    - Real-time Firestore `reviews` collection + compressed photo uploads via /api/review-photo (Vercel Blob)
 * 2. Local Preview Fallback Mode (when Firebase is not configured yet):
 *    - Works immediately out of the box using browser localStorage so the site never breaks
 */

import { createPanels } from './panels.js';
import { AGENCIES, PERSONAL_AREA_URL } from './agencies.mjs';
import { VIEW_SITES, viewUrls } from './view-links.mjs';
import { createSavedStore, createSavedUi } from './saved.mjs';

const STORAGE_KEY = 'shikum_community_reviews_v1';
const FIREBASE_CDN_VERSION = '10.14.1';

let HOTELS = [];
let reviewsByHotel = {};
let activeModalHotel = null;
let googleRatings = {}; // hotelId -> { rating, count } from /api/google-ratings
let stays = {}; // `${userId}_${hotelId}` -> { method }, merged by recomputeStays()
let publicStays = {}; // from /api/verified-stays: only stays that have a published review
let liveStays = {}; // from Firestore: the signed-in user's own stays, or all of them for admins
// Multi-choice filters: options in one group are alternatives, groups narrow each other.
const picks = { region: new Set(), board: new Set(), agency: new Set(), ent: new Set() };
// Where the user was headed when a login/verification gate appeared, so we can
// return them there instead of dropping them back on the homepage.
let pendingIntent = null; // { type: 'review', hotelId } | { type: 'feedback', hotelId }
let lastFocusedEl = null;
let applyingUrl = false;
// Map is the default view (Daniel's call); ?view=list in the URL overrides.
let currentView = 'map';

// Honest data provenance: fill in when the hotel list is re-verified against
// the Rehabilitation Division publications. Empty = not yet entered, and the
// UI says so instead of inventing a date.
const DATA_LAST_UPDATED = '27.12.2026'; // hotels, agencies, board and entitlements matched shikum.mod.gov.il/hotels
const DATA_SOURCE_LABEL = 'קטלוג המלונות של אגף השיקום (shikum.mod.gov.il/hotels)';

// Firebase runtime state
const cloud = {
  enabled: false,
  auth: null,
  db: null,
  photoUploads: false, // from /api/public-config: is photo storage set up?
  user: null,
  verified: false,
  isAdmin: false,
  gatekeeper: {
    inviteHint: 'ניתן לקבל קוד כניסה בקבוצות הזכאים הסגורות (וואטסאפ / טלגרם)',
    screeningQuestion: 'ציינו שם של אחת משתי חברות התיירות המורשות להזמנת ימי הבראה',
  },
  unsubscribeReviews: null,
  unsubscribeUser: null,
  unsubscribeStays: null,
  staysScope: '',
  sdk: null,
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeUrl(url) {
  if (!url) return '';
  try {
    const parsed = new URL(url, window.location.origin);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.href;
    }
  } catch {
    return '';
  }
  return '';
}

function loadLocalReviews() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveLocalReviews(data) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

function getHotelReviews(hotelId) {
  return reviewsByHotel[String(hotelId)] || reviewsByHotel[hotelId] || [];
}

function getAvgRating(hotelId) {
  const revs = getHotelReviews(hotelId);
  if (!revs.length) return null;
  const sum = revs.reduce((acc, r) => acc + Number(r.rating || 0), 0);
  return { avg: (sum / revs.length).toFixed(1), count: revs.length };
}

// The signed-in user's private list: favorites, hotels to visit, notes (see assets/saved.mjs)
const saved = createSavedStore({ cloud, onChange: () => onSavedChange() });
const savedUi = createSavedUi({ cloud, store: saved, signIn: () => signInWithGoogle(), onEditEnd: () => panels.refreshSaved() });

function onSavedChange() {
  const only = document.getElementById('savedOnly');
  const any = saved.ids().length > 0;
  document.getElementById('savedOnlyLabel').hidden = !any;
  const wasOnly = only.checked;
  if (!any) only.checked = false;
  if (wasOnly) render();
  else document.querySelectorAll('[data-marks]').forEach((el) => { el.innerHTML = savedUi.marksHtml(el.dataset.marks); });
  panels.refreshSaved();
  savedUi.refresh();
}

// Panels: "My reviews", admin panel, feedback inbox (see assets/panels.js)
const panels = createPanels({
  cloud,
  getHotels: () => HOTELS,
  getAllReviews: () => Object.values(reviewsByHotel).flat(),
  reviewItemHtml: (...a) => reviewItemHtml(...a),
  wireReviewActions: (...a) => wireReviewActions(...a),
  escapeHtml: (...a) => escapeHtml(...a),
  openHotelModal: (h) => openHotelModal(h),
  currentMonth: () => currentMonth(),
  stayFor: (...a) => stayFor(...a),
  signIn: () => signInWithGoogle(),
  apiPost: (...a) => apiPost(...a),
  saved,
  savedUi,
  onClose: () => {
    // Returning from any panel: reopen the hotel the user came from.
    if (pendingIntent?.type === 'feedback') pendingIntent = null;
    if (activeModalHotel) openHotelModal(activeModalHotel);
  },
});

function stayFor(userId, hotelId) {
  return userId ? stays[`${userId}_${hotelId}`] || null : null;
}

function recomputeStays() {
  const uid = cloud.user?.uid;
  // Live data wins over the cached public list for the records it covers.
  const base = cloud.isAdmin ? {} : Object.fromEntries(Object.entries(publicStays).filter(([id]) => !uid || !id.startsWith(`${uid}_`)));
  stays = { ...base, ...liveStays };
  panels.refresh();
  refreshOpenHotel();
}

async function loadPublicStays() {
  try {
    const res = await fetch('/api/verified-stays');
    if (!res.ok) return;
    const data = await res.json();
    publicStays = Object.fromEntries(Object.entries(data.stays || {}).map(([id, method]) => [id, { method }]));
    recomputeStays();
  } catch {
    /* badges are optional */
  }
}

/** (Re)subscribes to the stays this user may read. `stays` is private in the Firestore rules. */
function watchStays() {
  const scope = cloud.user ? (cloud.isAdmin ? 'admin' : cloud.user.uid) : '';
  if (cloud.staysScope === scope) return;
  cloud.staysScope = scope;
  cloud.unsubscribeStays?.();
  cloud.unsubscribeStays = null;
  liveStays = {};
  recomputeStays();
  if (!scope) return;
  const { collection, query, where, onSnapshot } = cloud.sdk;
  const all = collection(cloud.db, 'stays');
  cloud.unsubscribeStays = onSnapshot(
    cloud.isAdmin ? all : query(all, where('userId', '==', cloud.user.uid)),
    (snap) => {
      const next = {};
      snap.forEach((d) => {
        next[d.id] = d.data();
      });
      liveStays = next;
      recomputeStays();
    },
    (err) => console.warn('Firestore stays listener error:', err)
  );
}

/** Re-renders the open hotel card after live data changed, unless a panel covers it. */
function refreshOpenHotel() {
  if (!activeModalHotel) return;
  if (!document.getElementById('hotelModal').classList.contains('open')) return;
  if (document.getElementById('panelModal').classList.contains('open')) return;
  openHotelModal(activeModalHotel);
}

/** Review photos are Vercel Blob https links, or data:image URLs in local preview mode. */
function safePhotoSrc(src) {
  if (/^data:image\/(jpeg|png|webp);base64,/i.test(src || '')) return src;
  return safeUrl(src);
}

/** Best effort: removes a deleted review's photos so their links stop working. */
async function deleteReviewPhotos(urls) {
  if (urls?.length) await apiPost('/api/review-photo', { urls }, { method: 'DELETE' });
}

/** Uploads the chosen photos one by one. On failure removes what was uploaded and throws. */
async function uploadReviewPhotos(files, hotelId) {
  const urls = [];
  try {
    for (const file of files) {
      const { blob } = await compressImageToBlob(file);
      const { ok, data } = await apiPost(`/api/review-photo?hotelId=${Number(hotelId)}`, blob);
      if (!ok) throw new Error(data.error || 'העלאת התמונה נכשלה.');
      urls.push(data.url);
    }
    return urls;
  } catch (err) {
    deleteReviewPhotos(urls);
    throw err;
  }
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatStayMonth(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  return m ? `${m[2]}/${m[1]}` : '';
}

/** Calls one of our /api endpoints with the signed-in user's Firebase ID token. A Blob body is sent as is. */
async function apiPost(path, body, { method = 'POST' } = {}) {
  let res;
  try {
    const token = await cloud.user.getIdToken();
    res = await fetch(path, {
      method,
      headers: { 'Content-Type': body instanceof Blob ? 'application/octet-stream' : 'application/json', Authorization: `Bearer ${token}` },
      body: body instanceof Blob ? body : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, data: { error: 'אין חיבור לשרת. בדקו את הרשת ונסו שוב.' } };
  }
  let data = {};
  try {
    data = await res.json();
  } catch {
    /* empty body */
  }
  return { ok: res.ok, status: res.status, data };
}

function verifiedBadgeHtml(stay) {
  if (!stay) return '';
  const how = stay.method === 'admin' ? 'אומת ע"י מנהל' : 'אומת במיקום המלון';
  return `<span class="stay-badge" title="${how}">✓ שהייה מאומתת</span>`;
}

function reviewItemHtml(r, { showHotel = false } = {}) {
  const stay = stayFor(r.userId, r.hotelId);
  const isOwn = cloud.enabled && cloud.user && r.userId === cloud.user.uid;
  const canReport = cloud.enabled && cloud.user && !isOwn && r.id;
  const hotel = showHotel ? HOTELS.find((x) => Number(x.id) === Number(r.hotelId)) : null;
  const rating = Number(r.rating || 5);
  return `
    <div class="review-item${stay ? ' verified' : ''}" data-rev-id="${escapeHtml(r.id || '')}">
      ${hotel ? `<button type="button" class="link-btn rev-hotel" data-hotel-id="${hotel.id}">${escapeHtml(hotel.name)}</button>` : ''}
      <div class="review-head">
        <div class="review-who">
          <strong>${escapeHtml(r.author || 'חבר קהילה')}</strong>
          ${verifiedBadgeHtml(stay)}
        </div>
        <span class="stars">${'★'.repeat(rating)}${'☆'.repeat(5 - rating)}</span>
      </div>
      <div class="review-text">${escapeHtml(r.text)}</div>
      ${
        r.photos && r.photos.length
          ? `<div class="review-photos">${r.photos
              .map(safePhotoSrc)
              .filter(Boolean)
              .map((src, i) => `<button type="button" class="review-photo" aria-label="הגדלת תמונה ${i + 1}"><img src="${escapeHtml(src)}" alt="תמונה ${i + 1} מהביקורת" loading="lazy" /></button>`)
              .join('')}</div>`
          : ''
      }
      <div class="review-foot">
        <span>${r.stayMonth ? `שהייה: ${escapeHtml(formatStayMonth(r.stayMonth))} • ` : ''}${escapeHtml(r.date || '')}</span>
        <span class="review-actions">
          ${isOwn && r.id ? `<button type="button" class="btn-del-rev" data-rev-id="${escapeHtml(r.id)}">מחק</button>` : ''}
          ${canReport ? `<button type="button" class="btn-report" data-rev-id="${escapeHtml(r.id)}" data-hotel-id="${Number(r.hotelId)}">דיווח</button>` : ''}
          ${
            cloud.isAdmin && r.id && r.userId && !isOwn
              ? `<button type="button" class="btn-admin-stay" data-user-id="${escapeHtml(r.userId)}" data-hotel-id="${Number(r.hotelId)}" data-revoke="${stay ? '1' : ''}">${stay ? 'בטל אימות' : 'אמת שהייה'}</button>
                 <button type="button" class="btn-del-rev admin" data-rev-id="${escapeHtml(r.id)}">מחק (מנהל)</button>`
              : ''
          }
        </span>
      </div>
    </div>
  `;
}

/** Wires delete / report / admin buttons inside a container of review items. */
function wireReviewActions(container) {
  container.querySelectorAll('.review-photo').forEach((btn) => {
    btn.onclick = () => window.open(btn.querySelector('img').src, '_blank', 'noopener');
  });
  container.querySelectorAll('.btn-del-rev').forEach((btn) => {
    btn.onclick = async () => {
      const admin = btn.classList.contains('admin');
      if (!confirm(admin ? 'למחוק את הביקורת לצמיתות (פעולת מנהל)?' : 'למחוק את הביקורת שלך?')) return;
      const review = Object.values(reviewsByHotel).flat().find((r) => r.id === btn.dataset.revId);
      try {
        await cloud.sdk.deleteDoc(cloud.sdk.doc(cloud.db, 'reviews', btn.dataset.revId));
        await deleteReviewPhotos(review?.photos);
      } catch (err) {
        alert(`לא ניתן למחוק את הביקורת: ${err?.message || err}`);
      }
    };
  });
  container.querySelectorAll('.btn-report').forEach((btn) => {
    btn.onclick = async () => {
      const reason = prompt('מה חשוד בביקורת הזו? (אופציונלי)');
      if (reason === null) return;
      try {
        await cloud.sdk.setDoc(cloud.sdk.doc(cloud.db, 'reports', `${btn.dataset.revId}_${cloud.user.uid}`), {
          reviewId: btn.dataset.revId,
          hotelId: Number(btn.dataset.hotelId),
          reporterId: cloud.user.uid,
          reason: reason.slice(0, 500),
          createdAt: cloud.sdk.serverTimestamp(),
        });
        btn.textContent = 'דווח ✓';
        btn.disabled = true;
      } catch (err) {
        alert(`הדיווח לא נשלח: ${err?.message || err}`);
      }
    };
  });
  container.querySelectorAll('.btn-admin-stay').forEach((btn) => {
    btn.onclick = async () => {
      btn.disabled = true;
      const { ok, data } = await apiPost('/api/admin-verify-stay', {
        userId: btn.dataset.userId,
        hotelId: Number(btn.dataset.hotelId),
        revoke: Boolean(btn.dataset.revoke),
      });
      if (!ok) {
        alert(data.error || 'הפעולה נכשלה');
        btn.disabled = false;
      }
    };
  });
  container.querySelectorAll('.rev-hotel').forEach((btn) => {
    btn.onclick = () => {
      const h = HOTELS.find((x) => String(x.id) === btn.dataset.hotelId);
      if (h) {
        panels.beforeOpenHotel();
        openHotelModal(h);
      }
    };
  });
}

function checkinBlockHtml(h) {
  if (!cloud.enabled || !cloud.user || !cloud.verified) return '';
  if (stayFor(cloud.user.uid, h.id)) {
    return `<div class="checkin-box done">✓ השהייה שלך במלון זה מאומתת. הביקורות שלך עליו יסומנו כמאומתות.</div>`;
  }
  return `
    <div class="checkin-box">
      <button type="button" class="btn-checkin" id="checkinBtn">📍 אני במלון עכשיו – אימות שהייה</button>
      <span>המערכת בודקת ברגע הלחיצה שהמיקום עד כ־300 מטר מהמלון, כדי לסמן את הביקורת כ״שהייה מאומתת״. <strong>המיקום עצמו לא נשמר</strong> — נשמר רק סימון האימות. אפשר גם לא ללחוץ, והביקורת עדיין תתפרסם.</span>
    </div>`;
}

async function handleCheckin(h, btn) {
  if (!navigator.geolocation) {
    alert('הדפדפן לא תומך באיתור מיקום.');
    return;
  }
  btn.disabled = true;
  btn.textContent = 'מאתר מיקום...';
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      try {
        const { ok, data } = await apiPost('/api/checkin', {
          hotelId: Number(h.id),
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
        });
        alert(ok ? data.message || 'השהייה אומתה!' : data.error || 'האימות נכשל.');
      } catch (err) {
        alert(`האימות נכשל: ${err?.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = '📍 אני במלון עכשיו – אימות שהייה';
      }
    },
    (err) => {
      btn.disabled = false;
      btn.textContent = '📍 אני במלון עכשיו – אימות שהייה';
      alert(err.code === 1 ? 'יש לאשר גישה למיקום כדי לאמת שהייה.' : 'לא הצלחנו לאתר מיקום. נסו שוב בחוץ או ליד חלון.');
    },
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
  );
}

// Official wording, from each hotel's page on shikum.mod.gov.il (h.infoUrl).
const ACCESS_FIELDS = [
  ['accessibleRooms', 'חדר נגיש'],
  ['accessibleShower', 'מקלחת נגישה בחדר'],
  ['accessibleToilet', 'תא שירותים נגיש'],
  ['accessibleBalcony', 'מרפסת בחדר נגיש'],
  ['poolAccess', 'גישה לבריכה'],
  ['accessibleParking', 'חניה נגישה'],
  ['elevator', 'מעלית נגישה'],
];

/** The details we have for a hotel. Missing fields are left out. */
function accessibilityEntries(h) {
  return ACCESS_FIELDS.filter(([key]) => h.accessibility?.[key] !== undefined).map(([key, label]) => {
    const v = h.accessibility[key];
    const ok = typeof v === 'string' ? !/^(אין|לא)(\s|$)/.test(v) : v;
    return { label, ok, text: typeof v === 'string' ? v : v ? 'יש' : 'אין' };
  });
}

function hotelUrl(h) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('hotel', String(h.id));
  return url.toString();
}

async function shareLink({ title, text, url }) {
  if (navigator.share) {
    try {
      await navigator.share({ title, text, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return; // the user closed the share sheet
      /* sharing failed: fall through to WhatsApp */
    }
  }
  window.open(`https://wa.me/?text=${encodeURIComponent(`${text}\n${url}`)}`, '_blank', 'noopener');
}

async function copyLink(url, btn) {
  try {
    await navigator.clipboard.writeText(url);
    if (btn) {
      const old = btn.textContent;
      btn.textContent = 'הקישור הועתק ✓';
      setTimeout(() => { btn.textContent = old; }, 2200);
    }
  } catch {
    window.prompt('העתיקו את הקישור:', url);
  }
}

function currentFilterParams() {
  const params = new URLSearchParams();
  const q = document.getElementById('searchInput').value.trim();
  if (q) params.set('q', q);
  Object.entries(picks).forEach(([key, set]) => set.forEach((v) => params.append(key, v)));
  const sort = document.getElementById('sortSelect').value;
  if (sort !== 'name') params.set('sort', sort);
  if (document.getElementById('glattOnly').checked) params.set('glatt', '1');
  if (document.getElementById('newOnly').checked) params.set('new', '1');
  if (activeModalHotel) params.set('hotel', String(activeModalHotel.id));
  // Map is the default, so only the list view needs to be in the URL.
  if (currentView === 'list') params.set('view', 'list');
  return params;
}

function syncUrl({ push = false } = {}) {
  if (applyingUrl) return;
  const params = currentFilterParams();
  const qs = params.toString();
  const next = `${window.location.pathname}${qs ? `?${qs}` : ''}`;
  if (next === `${window.location.pathname}${window.location.search}`) return;
  if (push) history.pushState(null, '', next);
  else history.replaceState(null, '', next);
}

function applyUrlParams() {
  applyingUrl = true;
  try {
    const params = new URLSearchParams(window.location.search);
    document.getElementById('searchInput').value = params.get('q') || '';
    Object.entries(picks).forEach(([key, set]) => {
      set.clear();
      params.getAll(key).filter((v) => filterOptions(key).includes(v)).forEach((v) => set.add(v));
    });
    const sortEl = document.getElementById('sortSelect');
    sortEl.value = params.get('sort') || 'name';
    if (!sortEl.value) sortEl.value = 'name';
    document.getElementById('glattOnly').checked = params.get('glatt') === '1';
    document.getElementById('newOnly').checked = params.get('new') === '1';
    setView(params.get('view') === 'list' ? 'list' : 'map', { sync: false });
    return params.get('hotel');
  } finally {
    applyingUrl = false;
  }
}

function boardColor(board) {
  if (board === 'הכול כלול') return '#7c3aed';
  if (board === 'פנסיון מלא') return '#059669';
  if (board === 'חצי פנסיון') return '#2563eb';
  return '#d97706';
}

function boardClass(board) {
  if (board === 'הכול כלול') return 'all-inc';
  if (board === 'פנסיון מלא') return 'full';
  if (board === 'חצי פנסיון') return 'half';
  return 'bb';
}

// Initialize Leaflet map
const map = L.map('map').setView([31.45, 35.05], 8);
L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '&copy; OpenStreetMap contributors',
}).addTo(map);

const clusterGroup = L.markerClusterGroup();
map.addLayer(clusterGroup);

const MULTI_FILTERS = {
  region: { label: 'אזור', all: 'כל האזורים', field: 'primaryRegion', order: ['אילת', 'ים המלח', 'טבריה והכנרת', 'צפון', 'ירושלים והסביבה', 'מרכז', 'דרום'] },
  board: { label: 'בסיס אירוח', all: 'כל סוגי האירוח', field: 'boardType', order: ['הכול כלול', 'פנסיון מלא', 'חצי פנסיון', 'לינה וארוחת בוקר'] },
  agency: { label: 'חברת תיירות', all: 'שתי החברות', field: 'agency', order: Object.keys(AGENCIES) },
};

function filterOptions(key) {
  if (MULTI_FILTERS[key]) return MULTI_FILTERS[key].order;
  return [...new Set(HOTELS.flatMap((h) => h.entitlements || []))].sort((a, b) => a.localeCompare(b, 'he'));
}

/** Dropdowns with checkboxes for region, board and agency. */
function initMultiFilters() {
  Object.entries(MULTI_FILTERS).forEach(([key, f]) => {
    const el = document.querySelector(`.multi[data-filter="${key}"]`);
    el.innerHTML = `<summary><span class="multi-label">${f.label}</span><span class="multi-value"></span></summary>
      <div class="multi-menu" role="group" aria-label="${f.label}">${f.order
        .map((v) => `<label><input type="checkbox" value="${escapeHtml(v)}" /> ${escapeHtml(v)}</label>`)
        .join('')}</div>`;
    el.onchange = (e) => {
      if (e.target.checked) picks[key].add(e.target.value);
      else picks[key].delete(e.target.value);
      render({ fitMap: true });
    };
    el.addEventListener('toggle', () => {
      if (el.open) document.querySelectorAll('.multi[open]').forEach((o) => { if (o !== el) o.open = false; });
    });
  });
  document.addEventListener('click', (e) => {
    document.querySelectorAll('.multi[open]').forEach((o) => { if (!o.contains(e.target)) o.open = false; });
  });
  document.addEventListener('keydown', (e) => {
    const open = e.key === 'Escape' && document.querySelector('.multi[open]');
    if (!open) return;
    open.open = false;
    open.querySelector('summary').focus();
  });
}

function populateEntitlementFilters() {
  const chips = document.getElementById('entitlementChips');
  chips.innerHTML = '';
  ['', ...filterOptions('ent')].forEach((ent) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ent-chip';
    btn.dataset.ent = ent;
    btn.textContent = ent || 'כל סוגי הזכאות';
    btn.onclick = () => {
      if (!ent) picks.ent.clear();
      else if (!picks.ent.delete(ent)) picks.ent.add(ent);
      render({ fitMap: true });
    };
    chips.appendChild(btn);
  });
  syncFilterControls();
}

function syncFilterControls() {
  document.querySelectorAll('#entitlementChips .ent-chip').forEach((btn) => {
    const on = btn.dataset.ent ? picks.ent.has(btn.dataset.ent) : picks.ent.size === 0;
    btn.setAttribute('aria-pressed', String(on));
  });
  Object.entries(MULTI_FILTERS).forEach(([key, f]) => {
    const el = document.querySelector(`.multi[data-filter="${key}"]`);
    const chosen = f.order.filter((v) => picks[key].has(v));
    el.querySelectorAll('input').forEach((i) => { i.checked = picks[key].has(i.value); });
    el.querySelector('.multi-value').textContent = chosen.length > 1 ? `${chosen.length} נבחרו` : chosen[0] || f.all;
    el.classList.toggle('active', chosen.length > 0);
  });
}

function clearFilters() {
  document.getElementById('searchInput').value = '';
  Object.values(picks).forEach((set) => set.clear());
  document.getElementById('sortSelect').value = 'name';
  document.getElementById('glattOnly').checked = false;
  document.getElementById('newOnly').checked = false;
  document.getElementById('savedOnly').checked = false;
  render({ fitMap: true });
}

function fitMapToHotels(list) {
  const pts = list.filter((h) => typeof h.lat === 'number' && typeof h.lng === 'number');
  if (!pts.length) {
    map.setView([31.45, 35.05], 8);
    return;
  }
  if (pts.length === 1) {
    map.setView([pts[0].lat, pts[0].lng], 13);
    return;
  }
  map.fitBounds(L.latLngBounds(pts.map((h) => [h.lat, h.lng])), { padding: [36, 36], maxZoom: 13 });
}

function render({ fitMap = false } = {}) {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const sort = document.getElementById('sortSelect').value;
  const glatt = document.getElementById('glattOnly').checked;
  const isNew = document.getElementById('newOnly').checked;
  const savedOnly = document.getElementById('savedOnly').checked;

  syncFilterControls();
  updateFiltersCount();

  const filtered = HOTELS.filter((h) => {
    if (
      q &&
      !(
        (h.name || '').toLowerCase().includes(q) ||
        (h.regionRaw || '').toLowerCase().includes(q) ||
        (h.agency || '').toLowerCase().includes(q) ||
        (h.entitlements || []).some((e) => e.toLowerCase().includes(q))
      )
    ) {
      return false;
    }
    if (Object.entries(MULTI_FILTERS).some(([key, f]) => picks[key].size && !picks[key].has(h[f.field]))) return false;
    if (picks.ent.size && !(h.entitlements || []).some((e) => picks.ent.has(e))) return false;
    if (glatt && !h.kosherGlatt) return false;
    if (isNew && !h.isNew) return false;
    if (savedOnly && !saved.has(h.id)) return false;
    return true;
  });

  if (sort === 'region') {
    filtered.sort((a, b) => a.primaryRegion.localeCompare(b.primaryRegion, 'he') || a.name.localeCompare(b.name, 'he'));
  } else if (sort === 'google') {
    filtered.sort((a, b) => (googleRatings[b.id]?.rating || 0) - (googleRatings[a.id]?.rating || 0) || a.name.localeCompare(b.name, 'he'));
  } else if (sort === 'reviews') {
    filtered.sort((a, b) => getHotelReviews(b.id).length - getHotelReviews(a.id).length || a.name.localeCompare(b.name, 'he'));
  } else {
    filtered.sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }

  document.getElementById('countPill').textContent = `מציג ${filtered.length} מתוך ${HOTELS.length} מלונות`;
  const subtitle = document.getElementById('brandSubtitle');
  if (subtitle && HOTELS.length) {
    subtitle.textContent = `${HOTELS.length} מלונות ושירותים מאושרים • סינון לפי זכאות ואזור • חוויות מהקהילה`;
  }
  const activeLabels = [
    q && `חיפוש: ${q}`, ...Object.values(picks).map((set) => [...set].join(' או ')),
    glatt && 'כשרות גלאט', isNew && 'חדש להזמנות', savedOnly && 'רק מה ששמרתי',
  ].filter(Boolean);
  const summaryEl = document.getElementById('activeSummary');
  if (summaryEl) {
    summaryEl.textContent = activeLabels.length ? `סינון פעיל: ${activeLabels.join(' · ')}` : 'מציג את כל המלונות';
  }
  const clearBtn = document.getElementById('clearFiltersBtn');
  if (clearBtn) clearBtn.hidden = activeLabels.length === 0;
  syncUrl();

  // Update Map Markers
  clusterGroup.clearLayers();
  filtered.forEach((h) => {
    if (typeof h.lat !== 'number' || typeof h.lng !== 'number') return;
    const icon = L.divIcon({
      className: 'custom-pin',
      html: `<div style="width:16px;height:16px;border-radius:50%;background:${boardColor(h.boardType)};border:2.5px solid #fff;box-shadow:0 2px 6px rgba(0,0,0,0.35);"></div>`,
      iconSize: [16, 16],
      iconAnchor: [8, 8],
    });
    const marker = L.marker([h.lat, h.lng], { icon });
    marker.bindTooltip(
      `<strong>${escapeHtml(h.name)}</strong><br/>${escapeHtml(h.boardType)} • ${escapeHtml(h.agency)}`
    );
    marker.on('click', () => openHotelModal(h));
    clusterGroup.addLayer(marker);
  });

  if (fitMap) fitMapToHotels(filtered);

  // Update Sidebar Hotel Cards
  const listEl = document.getElementById('hotelList');
  listEl.innerHTML = '';
  if (!filtered.length) {
    listEl.innerHTML = `
      <div class="empty-state">
        <h2>לא נמצאו מלונות</h2>
        <p>אין מלון שמתאים לכל הסינונים שבחרתם. נסו להסיר סינון אחד, או הציגו את כל ${HOTELS.length} המלונות.</p>
        <button type="button" class="btn-primary" id="emptyClearBtn">הצגת כל המלונות</button>
      </div>`;
    document.getElementById('emptyClearBtn').onclick = clearFilters;
  }
  filtered.forEach((h) => {
    const rating = getAvgRating(h.id);
    const card = document.createElement('article');
    card.className = 'hotel-card';
    card.dataset.hotelId = String(h.id);
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${h.name}, ${h.primaryRegion}, ${h.boardType}. לחצו לפרטים וביקורות`);

    const thumbHtml = h.photoUrl
      ? `<img class="hotel-thumb" src="${escapeHtml(safeUrl(h.photoUrl))}" alt="${escapeHtml(h.name)}" loading="lazy" />`
      : '';

    card.innerHTML = `
      <div class="hotel-card-row">
        ${thumbHtml}
        <div class="hotel-card-main">
          <div class="hotel-card-top">
            <div class="hotel-name">${escapeHtml(h.name)} <span class="card-marks" data-marks="${Number(h.id)}">${savedUi.marksHtml(h.id)}</span></div>
            <div class="card-rating">${cardRatingHtml(h.id)}</div>
          </div>
          <div class="hotel-meta">${escapeHtml(h.primaryRegion)} • הזמנה דרך ${agencyButtonHtml(h)}</div>
          <div class="badges">
            <span class="badge ${boardClass(h.boardType)}">${escapeHtml(h.boardType)}</span>
            ${(h.entitlements || []).map((e) => `<span class="badge">${escapeHtml(e)}</span>`).join('')}
            ${h.kosherGlatt ? '<span class="badge glatt">כשרות גלאט</span>' : ''}
            ${h.isNew ? '<span class="badge new">חדש להזמנות</span>' : ''}
          </div>
        </div>
      </div>
    `;
    const openCard = () => {
      if (typeof h.lat === 'number' && typeof h.lng === 'number') {
        map.setView([h.lat, h.lng], 14);
      }
      openHotelModal(h);
    };
    card.onclick = openCard;
    card.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openCard();
      }
    };
    listEl.appendChild(card);
  });
}

function compressImageToBlob(file, maxWidth = 1000, quality = 0.75) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('שגיאה בקריאת התמונה'));
    reader.onload = (e) => {
      const img = new Image();
      img.onerror = () => reject(new Error('קובץ תמונה לא תקין'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const scale = Math.min(1, maxWidth / img.width);
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        canvas.toBlob(
          (blob) => {
            if (!blob) return reject(new Error('שגיאה בדחיסת התמונה'));
            resolve({ blob, dataUrl: canvas.toDataURL('image/jpeg', quality) });
          },
          'image/jpeg',
          quality
        );
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function renderAuthBar() {
  const bar = document.getElementById('authBar');
  if (!bar) return;

  if (!cloud.enabled) {
    bar.innerHTML = `<span class="auth-pill local" title="הגדירו משתני סביבה של Firebase ב-Vercel להפעלת ביקורות ענן ואימות קהילתי">מצב תצוגה מקומי</span>`;
    return;
  }

  if (!cloud.user) {
    bar.innerHTML = `
      <button type="button" class="btn-auth" id="googleSignInBtn">התחברות עם Google</button>
      <button type="button" class="btn-auth-ghost" id="feedbackBtn">✉️ פנייה</button>
    `;
    document.getElementById('feedbackBtn').onclick = () => panels.openFeedback();
    document.getElementById('googleSignInBtn').onclick = signInWithGoogle;
    return;
  }

  const displayName = escapeHtml(cloud.user.displayName || cloud.user.email || 'חבר קהילה');
  const verifiedBadge = cloud.verified
    ? `<span class="auth-pill verified">חבר קהילה מאומת ✓</span>`
    : `<button type="button" class="btn-verify-sm" id="openVerifyBtn">אימות קהילתי לכתיבת ביקורות</button>`;

  const actions = `
    <button type="button" class="btn-auth-ghost" data-act="saved">❤ הרשימה שלי</button>
    <button type="button" class="btn-auth-ghost" data-act="mine">הביקורות שלי</button>
    <button type="button" class="btn-auth-ghost" data-act="feedback">✉️ פנייה</button>
    ${cloud.isAdmin ? '<button type="button" class="btn-auth admin" data-act="admin">⚙️ ניהול</button>' : ''}
    <button type="button" class="btn-auth-ghost" data-act="signout">יציאה</button>`;
  bar.innerHTML = `
    <span class="user-name">${displayName}</span>
    ${verifiedBadge}
    <span class="acct-inline">${actions}</span>
    <details class="acct-menu">
      <summary class="btn-auth-ghost">☰ החשבון שלי</summary>
      <div class="acct-items">${actions}</div>
    </details>
  `;
  const acts = {
    saved: () => panels.openSaved(),
    mine: () => panels.openMine(),
    feedback: () => panels.openFeedback(),
    admin: () => panels.openAdmin(),
    signout: () => cloud.sdk.signOut(cloud.auth),
  };
  bar.querySelectorAll('[data-act]').forEach((b) => {
    b.onclick = () => {
      bar.querySelector('.acct-menu')?.removeAttribute('open');
      acts[b.dataset.act]();
    };
  });

  if (!cloud.verified) {
    document.getElementById('openVerifyBtn').onclick = openVerifyModal;
  }
}

async function signInWithGoogle() {
  if (!cloud.enabled || !cloud.auth) return;
  const provider = new cloud.sdk.GoogleAuthProvider();
  try {
    await cloud.sdk.signInWithPopup(cloud.auth, provider);
  } catch (err) {
    if (err?.code === 'auth/popup-closed-by-user' || err?.code === 'auth/cancelled-popup-request') return;
    if (err?.code === 'auth/popup-blocked') {
      await cloud.sdk.signInWithRedirect(cloud.auth, provider);
    } else {
      alert(`שגיאה בהתחברות עם Google: ${err?.message || err}`);
    }
  }
}

function openVerifyModal() {
  const modal = document.getElementById('verifyModal');
  const intentEl = document.getElementById('verifyIntent');
  if (intentEl) {
    const hotel = pendingIntent?.hotelId ? HOTELS.find((x) => Number(x.id) === Number(pendingIntent.hotelId)) : activeModalHotel;
    intentEl.textContent = hotel
      ? `אתם באמצע כתיבת ביקורת על ${hotel.name}. אחרי האימות הקצר נחזיר אתכם בדיוק לשם.`
      : 'אחרי האימות הקצר תוכלו לכתוב ביקורות בכל המלונות.';
  }
  document.getElementById('verifyInviteHint').textContent = cloud.gatekeeper.inviteHint;
  document.getElementById('verifyQuestionLabel').textContent = cloud.gatekeeper.screeningQuestion;
  document.getElementById('verifyError').textContent = '';
  document.getElementById('verifySuccess').textContent = '';
  modal.classList.add('open');
}

async function handleVerifySubmit(event) {
  event.preventDefault();
  const errEl = document.getElementById('verifyError');
  const okEl = document.getElementById('verifySuccess');
  const btn = document.getElementById('verifySubmitBtn');
  errEl.textContent = '';
  okEl.textContent = '';

  if (!cloud.user) {
    errEl.textContent = 'יש להתחבר קודם עם חשבון Google.';
    return;
  }

  const inviteCode = document.getElementById('inviteCodeInput').value.trim();
  const screeningAnswer = document.getElementById('screeningAnswerInput').value.trim();
  if (!inviteCode || !screeningAnswer) {
    errEl.textContent = 'נא למלא גם קוד הזמנה וגם תשובה לשאלת הסינון.';
    return;
  }

  btn.disabled = true;
  btn.textContent = 'מאמת...';
  try {
    const idToken = await cloud.user.getIdToken();
    const res = await fetch('/api/verify-member', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ inviteCode, screeningAnswer }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      errEl.textContent = `${data.error || 'האימות לא הצליח.'} בדקו שהקוד הועתק במלואו מהקבוצה הסגורה, בלי רווחים מיותרים, ונסו שוב. אם אין לכם קוד — אפשר לבקש אותו בקבוצת הזכאים הסגורה. הגלישה והקריאה באתר נשארות פתוחות בכל מקרה.`;
      return;
    }

    cloud.verified = true;
    okEl.textContent = data.message || 'האימות הושלם בהצלחה!';
    renderAuthBar();
    if (activeModalHotel) openHotelModal(activeModalHotel);
    setTimeout(() => {
      document.getElementById('verifyModal').classList.remove('open');
      if (activeModalHotel) maybeFocusPendingReview(activeModalHotel);
    }, 900);
  } catch (err) {
    errEl.textContent = `שגיאת תקשורת באימות: ${err?.message || err}. בדקו חיבור ונסו שוב — לא נשמר שום דבר חלקי.`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'אישור והמשך לכתיבת הביקורת';
  }
}

function reviewStepsHtml(currentStep, h) {
  const step = (n, title, body) => {
    const cls = n < currentStep ? 'done' : n === currentStep ? 'current' : '';
    const mark = n < currentStep ? ' — הושלם' : '';
    return `<li class="${cls}"><span><strong>${title}${mark}.</strong> ${body}</span></li>`;
  };
  return `<ol class="steps" aria-label="שלבי כתיבת ביקורת">
    ${step(1, 'התחברות עם Google', 'כדי למנוע ספאם וביקורות מזויפות, וכדי שתוכלו לערוך או למחוק את הביקורת שלכם. נשמרים רק שם התצוגה ומזהה החשבון.')}
    ${step(2, 'אימות קהילתי חד־פעמי', 'קוד הזמנה מהקבוצות הסגורות + שאלת סינון קצרה. לא מבקשים תעודת זהות, תעודת נכה או מידע רפואי — לעולם.')}
    ${step(3, 'כתיבת הביקורת', `נחזיר אתכם בדיוק לכאן, למלון ${escapeHtml(h.name)}. הביקורת מתפרסמת מיד, בלי המתנה לאישור.`)}
  </ol>`;
}

function reviewRulesHtml() {
  return `<ul class="rules-list">
    <li>ביקורת אחת לכל משתמש לכל מלון. אפשר לערוך או למחוק אותה בכל עת ב״הביקורות שלי״.</li>
    <li>תג ״✓ שהייה מאומתת״: המיקום נבדק ברגע הלחיצה על ״אני במלון עכשיו״ (עד כ־300 מטר מהמלון) או אושר ידנית על ידי מנהל. המיקום עצמו לא נשמר.</li>
    <li>ביקורת חשודה אפשר לדווח עליה, ומנהל הקהילה יכול להסיר ביקורות שמפרות את הכללים.</li>
    <li>נא לא לכתוב פרטים אישיים או רפואיים בביקורת.</li>
  </ul>`;
}

function buildReviewSectionHtml(h) {
  if (cloud.enabled && !cloud.user) {
    return `
      <div class="review-gate-box">
        <h4>רוצים לשתף חוויה מהמלון? הנה בדיוק מה שיקרה</h4>
        <p>גלישה וקריאת ביקורות פתוחות לכולם, בלי התחברות. כדי לכתוב ביקורת יש שלושה שלבים קצרים ושקופים:</p>
        ${reviewStepsHtml(1, h)}
        <button type="button" class="btn-primary" id="modalSignInBtn">שלב 1: התחברות עם Google — ואז חוזרים לכאן</button>
        <details><summary style="cursor:pointer;font-weight:700;">כללי הביקורות בקצרה</summary>${reviewRulesHtml()}</details>
      </div>
    `;
  }

  if (cloud.enabled && cloud.user && !cloud.verified) {
    return `
      <div class="review-gate-box">
        <h4>נשאר שלב אחד קצר לפני כתיבת הביקורת</h4>
        ${reviewStepsHtml(2, h)}
        <button type="button" class="btn-primary" id="modalVerifyBtn">שלב 2: אימות קהילתי קצר — ואז חוזרים לכאן</button>
        <details><summary style="cursor:pointer;font-weight:700;">כללי הביקורות בקצרה</summary>${reviewRulesHtml()}</details>
      </div>
    `;
  }

  const ownExisting = cloud.enabled && cloud.user && getHotelReviews(h.id).some((r) => r.userId === cloud.user.uid);
  if (ownExisting) {
    return `<div class="review-gate-box">
      <h4>כבר כתבתם ביקורת על המלון הזה ✓</h4>
      <p>יש ביקורת אחת לכל משתמש לכל מלון, כדי שהדירוג יישאר הוגן. אפשר לעדכן אותה בכל עת:</p>
      <button type="button" class="btn-primary" id="editOwnReviewBtn">עריכת הביקורת שלי</button>
    </div>`;
  }

  const defaultAuthor = cloud.user?.displayName || '';
  return `
    <details class="write-review" id="writeReviewDetails">
    <summary>✍️ כתבו ביקורת על המלון — מתפרסמת מיד</summary>
    <div class="review-form">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <h4 style="margin:0;">הביקורת שלכם</h4>
        <span style="font-size:13px;color:var(--muted);">
          ${cloud.enabled ? 'תתפרסם מיד ותהיה גלויה לקהילה' : 'מצב מקומי (נשמר בדפדפן שלך)'}
        </span>
      </div>
      <div>
        <span class="filters-label" id="starsLabel">הדירוג שלכם *</span>
        <div class="stars-input" id="starsInput" role="radiogroup" aria-labelledby="starsLabel">
          ${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-v="${n}" class="active" role="radio" aria-checked="${n === 5}" aria-label="${n} כוכבים">★</button>`).join('')}
        </div>
      </div>
      <label class="field-label">שם או כינוי (אופציונלי)
        <input type="text" id="revAuthor" maxlength="80" placeholder="איך יופיע שמכם ליד הביקורת" value="${escapeHtml(defaultAuthor.slice(0, 80))}" />
      </label>
      <label class="field-label">מתי שהיתם במלון? *
        <input type="month" id="revStayMonth" min="2015-01" max="${currentMonth()}" required />
      </label>
      <label class="field-label">איך היה? *
        <textarea id="revText" rows="4" maxlength="2000" placeholder="חדרים, אוכל, ספא, נגישות ושירות — מה כדאי לדעת לפני שמזמינים? (לפחות 5 תווים, בלי פרטים אישיים או רפואיים)"></textarea>
      </label>
      ${
        cloud.photoUploads || !cloud.enabled
          ? `<label class="field-label">תמונות (אופציונלי, עד 4)
        <input type="file" id="revPhotos" accept="image/*" multiple />
      </label>
      <div style="font-size:13.5px;color:var(--muted);">התמונות נדחסות אוטומטית לפני ההעלאה. נא לא להעלות מסמכים אישיים, תעודות או צילומי מסך עם פרטים מזהים.</div>`
          : ''
      }
      <div class="form-error" id="revError" role="alert"></div>
      <button type="button" class="btn-primary" id="submitRevBtn">פרסום הביקורת עכשיו</button>
      <details><summary style="cursor:pointer;font-weight:700;">כללי הביקורות בקצרה</summary>${reviewRulesHtml()}</details>
    </div>
    </details>
  `;
}

// ---------------------------------------------------------------------------
// Google Maps reviews and photos via /api/external-reviews
// ---------------------------------------------------------------------------
const externalCache = new Map();

const EXT_SOURCES = [
  { key: 'google', label: 'Google Maps', icon: 'G', color: '#1a73e8' },
];

function starsHtml(rating, max = 5) {
  const r = Math.round(Number(rating) || 0);
  return `<span class="stars">${'★'.repeat(Math.min(r, max))}${'☆'.repeat(Math.max(max - r, 0))}</span>`;
}

function externalSkeletonHtml() {
  return EXT_SOURCES.map(
    (src) => `
      <div class="ext-card loading">
        <div class="ext-card-head"><span class="ext-logo" style="background:${src.color}">${src.icon}</span>${src.label}</div>
        <div class="skeleton-line"></div><div class="skeleton-line short"></div>
      </div>`
  ).join('');
}

function extCardHtml(src, d) {
  const url = safeUrl(d && d.url);
  const head = `<div class="ext-card-head"><span class="ext-logo" style="background:${src.color}">${src.icon}</span>${src.label}</div>`;
  const linkLabel = `לכל הביקורות ב-${src.label}`;
  const link = url
    ? `<a class="ext-link" data-floating href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${linkLabel} ↗</a>`
    : '';

  if (!d || d.status !== 'ok') {
    const msg =
      d && d.status === 'not_found'
        ? 'לא נמצא עמוד תואם ב-Google Maps למלון הזה. אפשר לחפש ישירות שם.'
        : d && d.status === 'error'
          ? 'דירוג Google לא נטען כרגע — זה לא אומר שאין ביקורות. אפשר לקרוא אותן ישירות ב-Google Maps.'
          : `דירוגים וחוות דעת זמינים ב-${src.label}.`;
    return `<div class="ext-card ext-card-link">${head}<div class="ext-empty">${msg}</div>${link}</div>`;
  }

  const ratingRow =
    typeof d.rating === 'number'
      ? `<div class="ext-rating"><strong>${d.rating.toFixed(1)}</strong>${starsHtml(d.rating)}<span>${Number(d.count || 0).toLocaleString('he-IL')} ביקורות</span></div>`
      : '';
  const ranking = d.ranking ? `<div class="ext-ranking">${escapeHtml(d.ranking)}</div>` : '';
  const summary = d.summary ? `<div class="ext-summary">${escapeHtml(d.summary)}</div>` : '';
  const reviews = (d.reviews || [])
    .filter((r) => r.text)
    .slice(0, 3)
    .map(
      (r) => `
        <div class="ext-review">
          <div class="ext-review-meta">
            <span>${escapeHtml(r.author || 'גולש')}</span>
            ${typeof r.rating === 'number' ? starsHtml(r.rating) : ''}
          </div>
          ${r.title ? `<div class="ext-review-title">${escapeHtml(r.title)}</div>` : ''}
          <div class="ext-review-text">${escapeHtml(r.text)}</div>
          ${r.date ? `<div class="ext-review-date">${escapeHtml(r.date)}</div>` : ''}
        </div>`
    )
    .join('');
  return `<div class="ext-card">${head}${ratingRow}${ranking}${summary}${reviews}${link}</div>`;
}

function cardRatingHtml(hotelId) {
  const community = getAvgRating(hotelId);
  const g = googleRatings[hotelId];
  const parts = [];
  if (community) {
    parts.push(`<span class="r-community" title="דירוג קהילה">★ ${community.avg} <small>(${community.count})</small></span>`);
  }
  if (g && typeof g.rating === 'number') {
    parts.push(`<span class="r-google" title="דירוג Google (${Number(g.count || 0).toLocaleString('he-IL')} ביקורות)">G ${g.rating.toFixed(1)}</span>`);
  }
  return parts.join('');
}

function refreshCardRating(hotelId) {
  const el = document.querySelector(`.hotel-card[data-hotel-id="${hotelId}"] .card-rating`);
  if (el) el.innerHTML = cardRatingHtml(hotelId);
}

async function loadGoogleRatings() {
  try {
    const res = await fetch('/api/google-ratings');
    if (!res.ok) return;
    const data = await res.json();
    googleRatings = { ...(data.ratings || {}), ...googleRatings };
    render();
  } catch {
    /* static preview without /api */
  }
}

function renderExternalHero(h, google) {
  const hero = document.getElementById('extHero');
  if (!hero || h.photoUrl) return;
  const photos = (google && google.status === 'ok' && google.photos) || [];
  if (!photos.length) return;
  hero.innerHTML = `
    <div class="hero-carousel">
      ${photos
        .map(
          (p, i) => `
          <figure>
            <img src="${escapeHtml(safeUrl(p.src))}" alt="${escapeHtml(h.name)}" loading="${i === 0 ? 'eager' : 'lazy'}" />
            <figcaption>📷 ${
              safeUrl(p.attributionUrl)
                ? `<a href="${escapeHtml(safeUrl(p.attributionUrl))}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.attribution)}</a>`
                : escapeHtml(p.attribution)
            } · Google Maps</figcaption>
          </figure>`
        )
        .join('')}
    </div>`;
  hero.hidden = false;
  hero.querySelectorAll('img').forEach((img) => {
    img.onerror = () => {
      // Google photo links expire; ask once for a fresh one before giving up.
      if (img.dataset.retried) return img.closest('figure').remove();
      img.dataset.retried = '1';
      img.src = `${img.src}&retry=1`;
    };
  });
}

function renderExternal(h, data) {
  if (!activeModalHotel || activeModalHotel.id !== h.id) return;
  const strip = document.getElementById('extStrip');
  if (!strip) return;
  strip.innerHTML = EXT_SOURCES.map((src) => extCardHtml(src, data && data[src.key])).join('');
  renderExternalHero(h, data && data.google);
  const top = document.getElementById('view-google');
  if (top) {
    top.href = safeUrl(data?.google?.url) || viewUrls(h).google;
    document.getElementById('viewGoogleRating').innerHTML = googleRatingHtml(data?.google?.rating ? data.google : googleRatings[h.id]);
  }
}

/** Logo buttons to the hotel on other sites. They open in a floating window on computers. */
function viewRowHtml(h) {
  const urls = viewUrls(h);
  return `
    <nav class="view-row" aria-label="צפו במלון באתרים אחרים">
      <span class="view-title">צפו ב:</span>
      ${Object.entries(VIEW_SITES)
        .map(([site, { label, icon }]) => `<a class="view-link" id="view-${site}" data-floating href="${escapeHtml(urls[site])}" target="_blank" rel="noopener noreferrer"><span class="view-logo">${icon}${site === 'google' ? `<span id="viewGoogleRating">${googleRatingHtml(googleRatings[h.id])}</span>` : ''}</span>${label}</a>`)
        .join('')}
    </nav>`;
}

function googleRatingHtml(g) {
  return typeof g?.rating === 'number' ? `<span class="g-star" aria-hidden="true">★</span>${g.rating.toFixed(1)}` : '';
}

async function loadExternalReviews(h) {
  if (externalCache.has(h.id)) {
    renderExternal(h, externalCache.get(h.id));
    return;
  }
  let data = null;
  try {
    const res = await fetch(`/api/external-reviews?id=${encodeURIComponent(h.id)}`);
    if (res.ok) data = await res.json();
  } catch {
    /* offline or static hosting without /api */
  }
  if (!data) {
    // Static preview without serverless functions: link-only fallback
    data = { google: { status: 'link', url: viewUrls(h).google } };
  } else {
    externalCache.set(h.id, data);
    if (data.google && data.google.status === 'ok' && typeof data.google.rating === 'number') {
      googleRatings[h.id] = { rating: data.google.rating, count: data.google.count || 0 };
      refreshCardRating(h.id);
    }
  }
  renderExternal(h, data);
}

const HOME_TITLE = document.title;
const canonicalEl = document.querySelector('link[rel="canonical"]');
const HOME_CANONICAL = canonicalEl?.href || '';

function setPageMeta(h) {
  document.title = h ? `${h.name} — מפת מלונות הבראה` : HOME_TITLE;
  if (canonicalEl) canonicalEl.href = h ? `${HOME_CANONICAL}?hotel=${h.id}` : HOME_CANONICAL;
}

/** The agency's name as a button that opens the booking options. */
function agencyButtonHtml(h) {
  return `<button type="button" class="agency-link" data-book="${Number(h.id)}">${escapeHtml(h.agency)}</button>`;
}

function openBooking(h) {
  const a = AGENCIES[h.agency];
  const dialog = document.getElementById('bookingDialog');
  document.getElementById('bookingTitle').textContent = `הזמנה דרך ${h.agency}`;
  document.getElementById('bookingBody').innerHTML = `
    <p class="booking-hotel">${escapeHtml(h.name)}</p>
    <a class="booking-main" href="${PERSONAL_AREA_URL}" target="_blank" rel="noopener noreferrer">להזמנה אונליין באזור האישי ↗</a>
    <p class="booking-note">אחרי ההזדהות באזור האישי של אגף השיקום עוברים משם לאתר ההזמנות של ${escapeHtml(h.agency)}. שם גם רואים את יתרת הימים.</p>
    ${a ? `<a class="booking-alt" href="tel:${a.phone}">📞 הזמנה בטלפון: <bdi>${a.phone}</bdi></a>
    <a class="booking-alt" href="mailto:${a.email}">✉️ <bdi>${a.email}</bdi></a>` : ''}
    <a class="booking-alt" href="${escapeHtml(safeUrl(h.infoUrl))}" target="_blank" rel="noopener noreferrer">🏨 עמוד המלון באתר אגף השיקום ↗</a>
    <p class="booking-note">באתר הזה לא מזמינים ולא משלמים.</p>`;
  dialog.showModal();
}

/** On a computer, opens Google in a floating window beside the site; on a phone, the link opens as usual. */
function openFloating(e, link) {
  if (e.ctrlKey || e.metaKey || e.shiftKey || !window.matchMedia('(min-width: 861px) and (pointer: fine)').matches) return;
  const width = 560;
  const height = Math.min(820, window.screen.availHeight - 80);
  const left = window.screenX + 40;
  const win = window.open(link.href, '_blank', `popup,width=${width},height=${height},left=${left},top=${window.screenY + 60}`);
  if (!win) return; // blocked: let the link open a normal tab
  win.opener = null;
  e.preventDefault();
}

function initBookingAndLinks() {
  // Capture phase: a hotel card also opens on click and Enter.
  const onBook = (e) => {
    const btn = e.target.closest?.('[data-book]');
    if (!btn) return;
    if (e.type === 'keydown') {
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation();
      return;
    }
    e.stopPropagation();
    const h = HOTELS.find((x) => x.id === Number(btn.dataset.book));
    if (h) openBooking(h);
  };
  document.addEventListener('click', onBook, true);
  document.addEventListener('keydown', onBook, true);
  document.addEventListener('click', (e) => {
    const link = e.target.closest?.('a[data-floating]');
    if (link) openFloating(e, link);
  });
  const dialog = document.getElementById('bookingDialog');
  dialog.onclick = (e) => { if (e.target === dialog) dialog.close(); };
  document.getElementById('closeBooking').onclick = () => dialog.close();
}

function openHotelModal(h) {
  activeModalHotel = h;
  setPageMeta(h);
  const modal = document.getElementById('hotelModal');
  const scroller = modal.querySelector('.modal-body');
  // Live updates re-render the open card. Keep an open review form as is
  // (text, stars, chosen photos, upload in progress) and the scroll position.
  const sameHotel = document.getElementById('mBody').dataset.hotelId === String(h.id);
  const openForm = sameHotel ? document.querySelector('#mBody #writeReviewDetails[open]') : null;
  const oldBox = sameHotel ? document.querySelector('#mBody #savedBox') : null;
  const openNote = savedUi.isEditing(oldBox) ? oldBox : null;
  const focused = [openForm, openNote].some((el) => el?.contains(document.activeElement)) ? document.activeElement : null;
  const scrollTop = sameHotel ? scroller.scrollTop : 0;
  document.getElementById('mTitle').textContent = h.name;
  document.getElementById('mSub').textContent = h.regionRaw;

  const revs = getHotelReviews(h.id);
  const communityRating = getAvgRating(h.id);
  let selectedRating = 5;

  const photoBlock = h.photoUrl
    ? `
      <div class="hotel-hero">
        <img src="${escapeHtml(safeUrl(h.photoUrl))}" alt="${escapeHtml(h.name)}" />
        ${
          h.photoSource
            ? `<div class="source-caption">מקור תמונה: ${
                h.photoSourceUrl
                  ? `<a href="${escapeHtml(safeUrl(h.photoSourceUrl))}" target="_blank" rel="noopener noreferrer">${escapeHtml(h.photoSource)}</a>`
                  : escapeHtml(h.photoSource)
              }</div>`
            : ''
        }
      </div>
    `
    : '<div class="hotel-hero ext-hero" id="extHero" hidden></div>';

  const contactItems = [];
  if (h.website && safeUrl(h.website)) {
    contactItems.push(
      `<a class="contact-pill" href="${escapeHtml(safeUrl(h.website))}" target="_blank" rel="noopener noreferrer">🌐 אתר המלון הרשמי</a>`
    );
  }
  if (h.phone) {
    const telHref = `tel:${String(h.phone).replace(/[^\d+*#]/g, '')}`;
    contactItems.push(`<a class="contact-pill" href="${escapeHtml(telHref)}">📞 ${escapeHtml(h.phone)}</a>`);
  }
  const contactBlock = contactItems.length
    ? `<div class="contact-row">${contactItems.join('')}</div>`
    : '';

  const onlineSummaryBlock = h.onlineReviewSummary
    ? `
      <div class="online-summary-box">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px;">
          <h4 style="margin:0;font-size:14px;color:#0f172a;">סיכום חוות דעת מהרשת</h4>
          ${h.onlineRating ? `<span class="badge" style="background:#fef3c7;color:#92400e;">דירוג ברשת: ${escapeHtml(h.onlineRating)}</span>` : ''}
        </div>
        <div style="font-size:13.5px;line-height:1.55;">${escapeHtml(h.onlineReviewSummary)}</div>
        ${
          h.onlineReviewSources && h.onlineReviewSources.length
            ? `<div class="source-caption" style="margin-top:6px;">מקורות: ${h.onlineReviewSources
                .map((s) =>
                  s.url && safeUrl(s.url)
                    ? `<a href="${escapeHtml(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.label)}</a>`
                    : escapeHtml(s.label || s)
                )
                .join(' • ')}</div>`
            : ''
        }
      </div>
    `
    : '';

  const accessEntries = accessibilityEntries(h);
  const body = document.getElementById('mBody');
  body.dataset.hotelId = String(h.id);
  body.innerHTML = `
    ${photoBlock}
    ${contactBlock}
    <div class="action-row">
      <button type="button" class="btn-book" data-book="${Number(h.id)}">להזמנה דרך ${escapeHtml(h.agency)}</button>
    </div>
    ${viewRowHtml(h)}
    <section class="saved-box" id="savedBox" aria-label="הרשימה שלי"></section>

    <div class="key-facts" aria-label="פרטי המלון">
      <div class="key-fact"><b>אזור</b><span>${escapeHtml(h.primaryRegion)}</span></div>
      <div class="key-fact"><b>בסיס אירוח</b><span>${escapeHtml(h.boardRaw)}</span></div>
      <div class="key-fact"><b>הזמנה דרך</b><span>${agencyButtonHtml(h)}</span></div>
      <div class="key-fact"><b>סוגי זכאות</b><span>${(h.entitlements || []).map((e) => escapeHtml(e)).join(' • ')}</span></div>
      ${h.kosherGlatt ? '<div class="key-fact"><b>כשרות</b><span>גלאט</span></div>' : ''}
      ${h.isNew ? '<div class="key-fact"><b>סטטוס</b><span>חדש להזמנות</span></div>' : ''}
    </div>

    <section class="community-section">
      <div class="section-head">
        <h3>חוויות מהקהילה</h3>
        ${communityRating ? `<span class="rating-chip community">★ ${communityRating.avg} · ${communityRating.count} ביקורות</span>` : ''}
      </div>
      ${checkinBlockHtml(h)}
      <div id="reviewsList" style="display:grid;gap:10px;">
        ${
          revs.length
            ? [...revs]
                .sort((x, y) => Number(Boolean(stayFor(y.userId, y.hotelId))) - Number(Boolean(stayFor(x.userId, x.hotelId))))
                .map((r) => reviewItemHtml({ ...r, hotelId: r.hotelId ?? h.id }))
                .join('')
            : '<div style="font-size:15px;color:var(--muted);">עדיין אין ביקורות קהילה למלון הזה. היו הראשונים לשתף — זה עוזר לזכאים אחרים לבחור.</div>'
        }
      </div>
    ${buildReviewSectionHtml(h)}
    </section>

    <section class="ext-section">
      <div class="section-head">
        <h3>ביקורות Google</h3>
      </div>
      <div class="ext-strip" id="extStrip">${externalSkeletonHtml()}</div>
    </section>

    <section class="access-box" aria-label="מידע נגישות">
      <h3>♿ נגישות</h3>
      ${accessEntries.length ? `<ul class="access-grid">${accessEntries.map((e) => `<li><span class="${e.ok ? 'acc-yes' : 'acc-no'}" aria-hidden="true">${e.ok ? '✓' : '✗'}</span><span>${escapeHtml(e.label)}: <strong>${escapeHtml(e.text)}</strong></span></li>`).join('')}</ul>` : ''}
      <p style="margin:0;font-size:14px;color:var(--muted);">${h.accessibility?.note ? `<strong>${escapeHtml(h.accessibility.note)}</strong><br/>` : ''}מקור: <a href="${escapeHtml(safeUrl(h.infoUrl))}" target="_blank" rel="noopener noreferrer">עמוד המלון באתר אגף השיקום</a>, נבדק ב-${DATA_LAST_UPDATED}. לפני שמזמינים, ודאו מול חברת התיירות שהפרטים עדכניים.</p>
    </section>

    <div style="font-size:16px;line-height:1.65;">${escapeHtml(h.shortDesc)}</div>

    <div class="entitlement-box">
      <h3>איך מזמינים</h3>
      <div style="font-size:15.5px;line-height:1.65;">
        <strong>הזמנה דרך:</strong> ${agencyButtonHtml(h)} — ההזמנה נעשית מול חברת התיירות, אחרי וידוא זכאות מול אגף השיקום. באתר הזה לא מזמינים ולא משלמים.
        ${h.notes ? `<br/><strong>הערות:</strong> ${escapeHtml(h.notes)}` : ''}
      </div>
    </div>

    ${onlineSummaryBlock}

    <div class="pros-cons">
      <div class="pc-box">
        <h4 style="color:#065f46;">יתרונות בולטים</h4>
        <ul>${(h.pros || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
      </div>
      <div class="pc-box">
        <h4 style="color:#b91c1c;">נקודות לשים לב</h4>
        <ul>${(h.cons || []).map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>
      </div>
    </div>

    <div class="share-row">
      <button type="button" class="btn-share-hotel" id="shareHotelBtn">↗ שיתוף המלון ב־WhatsApp</button>
      <button type="button" class="btn-copy-link" id="copyHotelBtn">העתקת קישור למלון</button>
    </div>

    <button type="button" class="link-btn report-inaccuracy" id="reportInaccuracyBtn">✉️ מצאתם מידע שגוי על המלון? כתבו לנו</button>

  `;

  // Wire auth/verify buttons inside modal if present. Remember the intent so
  // login/verification returns the user to this hotel's review form.
  const modalSignInBtn = body.querySelector('#modalSignInBtn');
  if (modalSignInBtn) modalSignInBtn.onclick = () => {
    pendingIntent = { type: 'review', hotelId: h.id };
    signInWithGoogle();
  };

  const modalVerifyBtn = body.querySelector('#modalVerifyBtn');
  if (modalVerifyBtn) modalVerifyBtn.onclick = () => {
    pendingIntent = { type: 'review', hotelId: h.id };
    openVerifyModal();
  };

  const editOwnBtn = body.querySelector('#editOwnReviewBtn');
  if (editOwnBtn) editOwnBtn.onclick = () => panels.openMine();

  const shareHotelBtn = body.querySelector('#shareHotelBtn');
  if (shareHotelBtn) shareHotelBtn.onclick = () =>
    shareLink({
      title: h.name,
      text: `${h.name} — מלון הבראה ב${h.primaryRegion} (${h.boardType}, דרך ${h.agency}). פרטים וחוויות מהקהילה במפת מלונות הבראה, מיזם קהילתי עצמאי:`,
      url: hotelUrl(h),
    });
  const copyHotelBtn = body.querySelector('#copyHotelBtn');
  if (copyHotelBtn) copyHotelBtn.onclick = () => copyLink(hotelUrl(h), copyHotelBtn);

  wireReviewActions(body);
  const checkinBtn = body.querySelector('#checkinBtn');
  if (checkinBtn) checkinBtn.onclick = () => handleCheckin(h, checkinBtn);
  const reportInfoBtn = body.querySelector('#reportInaccuracyBtn');
  if (reportInfoBtn) reportInfoBtn.onclick = () => {
    pendingIntent = { type: 'feedback', hotelId: h.id };
    panels.openFeedback(h.id);
  };

  // Wire review form if unlocked
  const starEls = body.querySelectorAll('#starsInput button');
  if (starEls.length) {
    starEls.forEach((el) => {
      el.onclick = () => {
        selectedRating = Number(el.dataset.v);
        starEls.forEach((s) => {
          s.classList.toggle('active', Number(s.dataset.v) <= selectedRating);
          s.setAttribute('aria-checked', String(Number(s.dataset.v) === selectedRating));
        });
      };
    });
  }

  const submitBtn = body.querySelector('#submitRevBtn');
  if (submitBtn) {
    submitBtn.onclick = async () => {
      const errEl = body.querySelector('#revError');
      const showErr = (msg, focusSel) => {
        if (errEl) errEl.textContent = msg;
        if (focusSel) body.querySelector(focusSel)?.focus();
      };
      if (errEl) errEl.textContent = '';
      const text = body.querySelector('#revText').value.trim();
      if (text.length < 5) {
        showErr('כמעט שם: נא לכתוב לפחות 5 תווים על החוויה שלכם.', '#revText');
        return;
      }
      if (text.length > 2000) {
        showErr('הביקורת ארוכה מדי (מקסימום 2000 תווים). אפשר לקצר קצת ולנסות שוב.', '#revText');
        return;
      }
      const stayMonth = body.querySelector('#revStayMonth').value;
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(stayMonth) || stayMonth > currentMonth()) {
        showErr('נא לבחור את החודש שבו שהיתם במלון (לא בעתיד).', '#revStayMonth');
        return;
      }
      const author = body.querySelector('#revAuthor').value.trim() || 'חבר קהילה';
      const files = Array.from(body.querySelector('#revPhotos')?.files || []).slice(0, 4);

      submitBtn.disabled = true;
      submitBtn.textContent = 'מעלה ביקורת...';

      let uploadedUrls = [];
      try {
        if (cloud.enabled) {
          try {
            uploadedUrls = await uploadReviewPhotos(files, h.id);
          } catch (err) {
            // A photo problem must never cost someone their review.
            if (!confirm(`התמונות לא הועלו: ${err?.message || err}\nלפרסם את הביקורת בלי תמונות?`)) return;
          }

          await cloud.sdk.setDoc(cloud.sdk.doc(cloud.db, 'reviews', `${cloud.user.uid}_${Number(h.id)}`), {
            hotelId: Number(h.id),
            userId: cloud.user.uid,
            author,
            rating: Number(selectedRating),
            text,
            stayMonth,
            photos: uploadedUrls,
            date: new Date().toLocaleDateString('he-IL'),
            createdAt: cloud.sdk.serverTimestamp(),
          });
        } else {
          const photos = [];
          for (const f of files) {
            const { dataUrl } = await compressImageToBlob(f);
            photos.push(dataUrl);
          }
          const all = loadLocalReviews();
          all[h.id] = all[h.id] || [];
          all[h.id].unshift({
            author,
            rating: selectedRating,
            text,
            stayMonth,
            photos,
            date: new Date().toLocaleDateString('he-IL'),
          });
          saveLocalReviews(all);
          reviewsByHotel = all;
          render();
          body.querySelector('#writeReviewDetails')?.remove();
          openHotelModal(h);
        }
      } catch (err) {
        deleteReviewPhotos(uploadedUrls);
        const errEl2 = body.querySelector('#revError');
        if (errEl2) errEl2.textContent = `הביקורת לא פורסמה: ${err?.message || err}. הטקסט שלכם נשאר כאן — אפשר לנסות שוב.`;
        else alert(`שגיאה בפרסום הביקורת: ${err?.message || err}`);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'פרסום הביקורת עכשיו';
      }
    };
  }

  const newForm = body.querySelector('#writeReviewDetails');
  if (openForm && newForm) newForm.replaceWith(openForm);
  const savedBox = body.querySelector('#savedBox');
  if (openNote) savedBox.replaceWith(openNote);
  else savedUi.mount(savedBox, h.id);

  const wasOpen = modal.classList.contains('open');
  if (!wasOpen && !sameHotel) lastFocusedEl = document.activeElement;
  modal.classList.add('open');
  syncUrl({ push: !wasOpen });
  if (!wasOpen) document.getElementById('closeModal').focus();
  loadExternalReviews(h);
  scroller.scrollTop = scrollTop;
  if (focused?.isConnected) focused.focus({ preventScroll: true });
  maybeFocusPendingReview(h);
}

function maybeFocusPendingReview(h) {
  if (!pendingIntent || pendingIntent.type !== 'review' || Number(pendingIntent.hotelId) !== Number(h.id)) return;
  if (document.getElementById('verifyModal').classList.contains('open')) return; // focus after it closes
  const details = document.getElementById('writeReviewDetails');
  if (!details) return; // still gated; keep intent until the form exists
  details.open = true;
  pendingIntent = null;
  details.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => document.getElementById('revText')?.focus(), 350);
}

function forgetOpenHotel() {
  activeModalHotel = null;
  delete document.getElementById('mBody').dataset.hotelId;
  setPageMeta(null);
}

function closeHotelModal() {
  const modal = document.getElementById('hotelModal');
  if (!modal.classList.contains('open')) return;
  modal.classList.remove('open');
  forgetOpenHotel();
  syncUrl();
  if (lastFocusedEl && document.contains(lastFocusedEl)) lastFocusedEl.focus();
}

async function fetchPublicConfig() {
  try {
    const res = await fetch('/api/public-config', { cache: 'no-store' });
    if (res.ok) {
      const cfg = await res.json();
      if (cfg?.gatekeeper) {
        cloud.gatekeeper = { ...cloud.gatekeeper, ...cfg.gatekeeper };
      }
      cloud.photoUploads = Boolean(cfg?.photoUploads);
      if (cfg?.configured && cfg?.firebase) {
        return cfg.firebase;
      }
    }
  } catch {
    // Running statically without Vercel serverless functions; try local config file
  }

  try {
    const mod = await import('../firebase/firebase-config.js');
    if (mod?.firebaseConfig?.apiKey && mod.firebaseConfig.apiKey !== 'YOUR_API_KEY') {
      return mod.firebaseConfig;
    }
  } catch {
    // No local firebase-config.js — stay in localStorage fallback mode
  }
  return null;
}

async function initFirebaseIfConfigured() {
  const firebaseConfig = await fetchPublicConfig();
  if (!firebaseConfig) {
    cloud.enabled = false;
    reviewsByHotel = loadLocalReviews();
    renderAuthBar();
    render();
    return;
  }

  try {
    const [appMod, authMod, fsMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-firestore.js`),
    ]);

    const app = appMod.initializeApp(firebaseConfig);
    cloud.auth = authMod.getAuth(app);
    cloud.db = fsMod.getFirestore(app);
    cloud.sdk = { ...authMod, ...fsMod };
    cloud.enabled = true;

    // Live subscription to all community reviews
    const q = fsMod.query(fsMod.collection(cloud.db, 'reviews'), fsMod.orderBy('createdAt', 'desc'));
    cloud.unsubscribeReviews = fsMod.onSnapshot(
      q,
      (snap) => {
        const grouped = {};
        snap.forEach((docSnap) => {
          const d = docSnap.data();
          const key = String(d.hotelId);
          grouped[key] = grouped[key] || [];
          grouped[key].push({ id: docSnap.id, ...d });
        });
        reviewsByHotel = grouped;
        render();
        panels.refresh();
        refreshOpenHotel();
      },
      (err) => {
        console.warn('Firestore reviews listener error:', err);
      }
    );

    loadPublicStays();

    // Watch Auth + verified member status in users/{uid}
    authMod.onAuthStateChanged(cloud.auth, (user) => {
      cloud.user = user;
      cloud.verified = false;
      cloud.isAdmin = false;
      if (cloud.unsubscribeUser) {
        cloud.unsubscribeUser();
        cloud.unsubscribeUser = null;
      }

      if (user) {
        const userRef = fsMod.doc(cloud.db, 'users', user.uid);
        cloud.unsubscribeUser = fsMod.onSnapshot(
          userRef,
          (docSnap) => {
            cloud.verified = Boolean(docSnap.exists() && docSnap.data()?.verified === true);
            cloud.isAdmin = Boolean(docSnap.exists() && docSnap.data()?.role === 'admin');
            watchStays();
            renderAuthBar();
            panels.refresh();
            refreshOpenHotel();
          },
          () => {
            cloud.verified = false;
            renderAuthBar();
          }
        );
      }
      watchStays();
      renderAuthBar();
      refreshOpenHotel();
      saved.watch();
    });

    renderAuthBar();
  } catch (err) {
    console.warn('Firebase init failed, falling back to localStorage mode:', err);
    cloud.enabled = false;
    reviewsByHotel = loadLocalReviews();
    renderAuthBar();
    render();
  }
}

function initDisclaimer() {
  const btn = document.getElementById('disclaimerClose');
  if (!btn) return;
  btn.onclick = () => {
    document.documentElement.classList.add('disclaimer-dismissed');
    try {
      sessionStorage.setItem('shikum_disclaimer_dismissed_v1', '1');
    } catch {
      /* storage disabled: hidden for this visit only */
    }
  };
}

function updateFiltersCount() {
  const active = Object.values(picks).reduce((n, set) => n + set.size, 0)
    + ['glattOnly', 'newOnly', 'savedOnly'].filter((id) => document.getElementById(id).checked).length;
  const el = document.getElementById('filtersCount');
  if (!el) return;
  el.textContent = String(active);
  el.hidden = active === 0;
}

function initFiltersToggle() {
  const btn = document.getElementById('filtersToggle');
  const panel = document.getElementById('filtersAdvanced');
  if (!btn || !panel) return;
  btn.onclick = () => {
    const open = !panel.classList.contains('open');
    panel.classList.toggle('open', open);
    btn.setAttribute('aria-expanded', String(open));
  };
}

function setView(view, { sync = true } = {}) {
  currentView = view === 'list' ? 'list' : 'map';
  document.body.classList.toggle('view-map', currentView === 'map');
  document.body.classList.toggle('view-list', currentView === 'list');
  if (sync) window.scrollTo(0, 0);
  document.getElementById('viewListBtn')?.setAttribute('aria-pressed', String(currentView === 'list'));
  document.getElementById('viewMapBtn')?.setAttribute('aria-pressed', String(currentView === 'map'));
  if (sync) syncUrl();
  if (currentView === 'map') {
    setTimeout(() => {
      map.invalidateSize();
      const filteredIds = new Set(
        [...document.querySelectorAll('.hotel-card')].map((c) => c.dataset.hotelId)
      );
      fitMapToHotels(HOTELS.filter((h) => filteredIds.has(String(h.id))));
    }, 60);
  }
}

async function bootstrap() {
  // Map first by default; applyUrlParams() below honors ?view=list.
  setView('map', { sync: false });
  document.getElementById('viewListBtn').onclick = () => setView('list');
  document.getElementById('viewMapBtn').onclick = () => setView('map');

  // Wire modal close handlers
  document.getElementById('closeModal').onclick = closeHotelModal;
  document.getElementById('hotelModal').onclick = (e) => {
    if (e.target.id === 'hotelModal') closeHotelModal();
  };

  const closeVerify = () => document.getElementById('verifyModal').classList.remove('open');
  document.getElementById('closeVerifyModal').onclick = closeVerify;
  document.getElementById('verifyModal').onclick = (e) => {
    if (e.target.id === 'verifyModal') closeVerify();
  };
  document.getElementById('verifyForm').addEventListener('submit', handleVerifySubmit);

  const howModal = document.getElementById('howModal');
  const openHow = () => {
    lastFocusedEl = document.activeElement;
    howModal.classList.add('open');
    document.getElementById('closeHow').focus();
  };
  const closeHow = () => {
    howModal.classList.remove('open');
    if (lastFocusedEl && document.contains(lastFocusedEl)) lastFocusedEl.focus();
  };
  document.getElementById('howBtn').onclick = openHow;
  document.getElementById('footerHowBtn').onclick = openHow;
  document.getElementById('closeHow').onclick = closeHow;
  howModal.onclick = (e) => { if (e.target.id === 'howModal') closeHow(); };

  document.getElementById('shareSiteBtn').onclick = () =>
    shareLink({
      title: 'מפת מלונות הבראה — מיזם קהילתי עצמאי',
      text: 'מפת מלונות הבראה וחמי מרפא לזכאים: 103 מלונות, סינון לפי זכאות ואזור, וחוויות מהקהילה. מיזם קהילתי עצמאי:',
      url: 'https://shikum-hotels.vercel.app/',
    });
  document.getElementById('clearFiltersBtn').onclick = clearFilters;

  // Keep Tab inside the top dialog.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Tab' || document.getElementById('bookingDialog').open) return;
    const dialog = ['verifyModal', 'howModal', 'panelModal', 'hotelModal']
      .map((id) => document.getElementById(id))
      .find((m) => m.classList.contains('open'));
    if (!dialog) return;
    const items = [...dialog.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select, textarea, summary')].filter((el) => el.offsetParent);
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const inside = dialog.contains(document.activeElement);
    if (e.shiftKey ? !inside || document.activeElement === first : !inside || document.activeElement === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || document.getElementById('bookingDialog').open) return;
    if (document.getElementById('verifyModal').classList.contains('open')) closeVerify();
    else if (howModal.classList.contains('open')) closeHow();
    else if (document.getElementById('panelModal').classList.contains('open')) {
      document.getElementById('closePanel').click();
    } else if (document.getElementById('hotelModal').classList.contains('open')) closeHotelModal();
  });

  window.addEventListener('popstate', () => {
    const hotelId = applyUrlParams();
    const h = hotelId ? HOTELS.find((x) => String(x.id) === String(hotelId)) : null;
    panels.dismiss();
    // Settle the hotel before render(): it syncs the URL from this state.
    if (h) activeModalHotel = h;
    else {
      document.getElementById('hotelModal').classList.remove('open');
      forgetOpenHotel();
    }
    populateEntitlementFilters();
    render({ fitMap: true });
    if (h) openHotelModal(h);
  });

  const dataNote = document.getElementById('dataUpdatedNote');
  if (dataNote) {
    dataNote.textContent = DATA_LAST_UPDATED
      ? `הרשימה נבדקה לאחרונה מול המקור ב-${DATA_LAST_UPDATED}. מקור: ${DATA_SOURCE_LABEL}.`
      : `טרם הוזן תאריך עדכון מאומת לרשימה. מקור: ${DATA_SOURCE_LABEL}.`;
  }
  initDisclaimer();
  initFiltersToggle();
  initMultiFilters();
  initBookingAndLinks();
  panels.init();

  ['searchInput', 'sortSelect', 'glattOnly', 'newOnly', 'savedOnly'].forEach(
    (id) => document.getElementById(id).addEventListener('input', () => render({ fitMap: true }))
  );

  // Load single source of truth hotel dataset
  const resp = await fetch('./data/hotels.json');
  HOTELS = await resp.json();
  const deepLinkHotelId = applyUrlParams();
  populateEntitlementFilters();
  reviewsByHotel = loadLocalReviews();
  render({ fitMap: true });
  if (deepLinkHotelId) {
    const h = HOTELS.find((x) => String(x.id) === String(deepLinkHotelId));
    if (h) openHotelModal(h);
  }
  loadGoogleRatings();

  await initFirebaseIfConfigured();
}

bootstrap();
