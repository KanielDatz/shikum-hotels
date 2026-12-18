/**
 * Shikum Hotels Community Map — Frontend Application (ES Module)
 *
 * Modes:
 * 1. Cloud Firebase Mode (when Vercel /api/public-config or local firebase/firebase-config.js provides Firebase config):
 *    - Google Sign-In via Firebase Auth
 *    - Zero-PHI community gatekeeper via POST /api/verify-member (sets users/{uid}.verified = true)
 *    - Real-time Firestore `reviews` collection + Firebase Storage compressed photo uploads
 * 2. Local Preview Fallback Mode (when Firebase is not configured yet):
 *    - Works immediately out of the box using browser localStorage so the site never breaks
 */

import { inject } from '@vercel/analytics';
import { createPanels } from './panels.js';

// Initialize Vercel Web Analytics
inject();

const STORAGE_KEY = 'shikum_community_reviews_v1';
const FIREBASE_CDN_VERSION = '10.14.1';

let HOTELS = [];
let reviewsByHotel = {};
let activeModalHotel = null;
let googleRatings = {}; // hotelId -> { rating, count } from /api/google-ratings
let stays = {}; // `${userId}_${hotelId}` -> { method } from Firestore `stays`

// Firebase runtime state
const cloud = {
  enabled: false,
  auth: null,
  db: null,
  storage: null,
  user: null,
  verified: false,
  isAdmin: false,
  gatekeeper: {
    inviteHint: 'ניתן לקבל קוד כניסה בקבוצות הזכאים הסגורות (וואטסאפ / טלגרם)',
    screeningQuestion: 'ציינו שם של אחת משתי חברות התיירות המורשות להזמנת ימי הבראה',
  },
  unsubscribeReviews: null,
  unsubscribeUser: null,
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
});

function stayFor(userId, hotelId) {
  return userId ? stays[`${userId}_${hotelId}`] || null : null;
}

function currentMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function formatStayMonth(ym) {
  const m = /^(\d{4})-(\d{2})$/.exec(ym || '');
  return m ? `${m[2]}/${m[1]}` : '';
}

/** POST to one of our /api endpoints with the signed-in user's Firebase ID token. */
async function apiPost(path, body) {
  const token = await cloud.user.getIdToken();
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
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
              .map((src) => `<img src="${escapeHtml(safeUrl(src) || src)}" alt="" onclick="window.open(this.src)" />`)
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
  container.querySelectorAll('.btn-del-rev').forEach((btn) => {
    btn.onclick = async () => {
      const admin = btn.classList.contains('admin');
      if (!confirm(admin ? 'למחוק את הביקורת לצמיתות (פעולת מנהל)?' : 'למחוק את הביקורת שלך?')) return;
      try {
        await cloud.sdk.deleteDoc(cloud.sdk.doc(cloud.db, 'reviews', btn.dataset.revId));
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
      <span>האימות נעשה לפי המיקום שלך ברגע הלחיצה. המיקום עצמו לא נשמר.</span>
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

function populateEntitlementFilters() {
  const select = document.getElementById('entitlementSelect');
  const mapChips = document.getElementById('mapEntitlementChips');
  const set = new Set();
  HOTELS.forEach((h) => (h.entitlements || []).forEach((e) => set.add(e)));
  const ordered = Array.from(set).sort((a, b) => a.localeCompare(b, 'he'));

  select.innerHTML = '<option value="">כל סוגי הזכאות</option>';
  ordered.forEach((ent) => {
    const opt = document.createElement('option');
    opt.value = ent;
    opt.textContent = ent;
    select.appendChild(opt);
  });

  if (mapChips) {
    mapChips.innerHTML = '';
    const allChip = document.createElement('button');
    allChip.type = 'button';
    allChip.className = 'ent-chip active';
    allChip.dataset.ent = '';
    allChip.textContent = 'הכל';
    allChip.onclick = () => {
      select.value = '';
      render();
    };
    mapChips.appendChild(allChip);

    ordered.forEach((ent) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ent-chip';
      btn.dataset.ent = ent;
      btn.textContent = ent;
      btn.onclick = () => {
        select.value = select.value === ent ? '' : ent;
        render();
      };
      mapChips.appendChild(btn);
    });
  }
}

function syncEntitlementChipState(activeEnt) {
  const mapChips = document.getElementById('mapEntitlementChips');
  if (!mapChips) return;
  mapChips.querySelectorAll('.ent-chip').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.ent === activeEnt);
  });
}

function render() {
  const q = document.getElementById('searchInput').value.trim().toLowerCase();
  const region = document.getElementById('regionSelect').value;
  const board = document.getElementById('boardSelect').value;
  const agency = document.getElementById('agencySelect').value;
  const ent = document.getElementById('entitlementSelect').value;
  const glatt = document.getElementById('glattOnly').checked;
  const isNew = document.getElementById('newOnly').checked;

  syncEntitlementChipState(ent);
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
    if (region && h.primaryRegion !== region) return false;
    if (board && h.boardType !== board) return false;
    if (agency && h.agency !== agency) return false;
    if (ent && !(h.entitlements || []).includes(ent)) return false;
    if (glatt && !h.kosherGlatt) return false;
    if (isNew && !h.isNew) return false;
    return true;
  });

  document.getElementById('countPill').textContent = `מציג ${filtered.length} מתוך ${HOTELS.length} מלונות`;
  const subtitle = document.getElementById('brandSubtitle');
  if (subtitle && HOTELS.length) {
    subtitle.textContent = `${HOTELS.length} מלונות ושירותים מאושרים • סינון זכאויות • ביקורות עם תמונות וכוכבים`;
  }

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

  // Update Sidebar Hotel Cards
  const listEl = document.getElementById('hotelList');
  listEl.innerHTML = '';
  filtered.forEach((h) => {
    const rating = getAvgRating(h.id);
    const card = document.createElement('div');
    card.className = 'hotel-card';
    card.dataset.hotelId = String(h.id);

    const thumbHtml = h.photoUrl
      ? `<img class="hotel-thumb" src="${escapeHtml(safeUrl(h.photoUrl))}" alt="${escapeHtml(h.name)}" loading="lazy" />`
      : '';

    card.innerHTML = `
      <div class="hotel-card-row">
        ${thumbHtml}
        <div class="hotel-card-main">
          <div class="hotel-card-top">
            <div class="hotel-name">${escapeHtml(h.name)}</div>
            <div class="card-rating">${cardRatingHtml(h.id)}</div>
          </div>
          <div style="font-size:12px;color:var(--muted);">${escapeHtml(h.primaryRegion)} • ${escapeHtml(h.agency)}</div>
          <div class="badges">
            <span class="badge ${boardClass(h.boardType)}">${escapeHtml(h.boardType)}</span>
            ${h.kosherGlatt ? '<span class="badge glatt">כשרות גלאט</span>' : ''}
            ${h.isNew ? '<span class="badge new">חדש להזמנות</span>' : ''}
          </div>
        </div>
      </div>
    `;
    card.onclick = () => {
      if (typeof h.lat === 'number' && typeof h.lng === 'number') {
        map.setView([h.lat, h.lng], 14);
      }
      openHotelModal(h);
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
    if (err?.code === 'auth/popup-blocked' || err?.code === 'auth/cancelled-popup-request') {
      await cloud.sdk.signInWithRedirect(cloud.auth, provider);
    } else {
      alert(`שגיאה בהתחברות עם Google: ${err?.message || err}`);
    }
  }
}

function openVerifyModal() {
  const modal = document.getElementById('verifyModal');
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
      errEl.textContent = data.error || 'האימות נכשל. בדקו את הקוד והתשובה ונסו שוב.';
      return;
    }

    cloud.verified = true;
    okEl.textContent = data.message || 'האימות הושלם בהצלחה!';
    renderAuthBar();
    if (activeModalHotel) openHotelModal(activeModalHotel);
    setTimeout(() => {
      document.getElementById('verifyModal').classList.remove('open');
    }, 900);
  } catch (err) {
    errEl.textContent = `שגיאת תקשורת באימות: ${err?.message || err}`;
  } finally {
    btn.disabled = false;
    btn.textContent = 'אמת חברות קהילה';
  }
}

function buildReviewSectionHtml(h) {
  if (cloud.enabled && !cloud.user) {
    return `
      <div class="review-gate-box">
        <h4>רוצים לשתף ביקורת ותמונות?</h4>
        <p>התחברו עם חשבון Google והשלימו אימות קהילתי קצר (ללא ת"ז, תעודת נכה או מידע רפואי).</p>
        <button type="button" class="btn-primary" id="modalSignInBtn">התחברות עם Google</button>
      </div>
    `;
  }

  if (cloud.enabled && cloud.user && !cloud.verified) {
    return `
      <div class="review-gate-box">
        <h4>אימות קהילתי חד-פעמי לפני פרסום ביקורת</h4>
        <p>לשמירה על איכות הקהילה, נדרש קוד הזמנה קהילתי + שאלת סינון קצרה (ללא העלאת מסמכים או פרטים רפואיים).</p>
        <button type="button" class="btn-primary" id="modalVerifyBtn">השלמת אימות קהילתי</button>
      </div>
    `;
  }

  const ownExisting = cloud.enabled && cloud.user && getHotelReviews(h.id).some((r) => r.userId === cloud.user.uid);
  if (ownExisting) {
    return `<div class="review-gate-box"><p>כבר כתבת ביקורת על המלון הזה. אפשר לערוך אותה ב"הביקורות שלי".</p></div>`;
  }

  const defaultAuthor = cloud.user?.displayName || '';
  return `
    <details class="write-review">
    <summary>✍️ כתבו ביקורת על המלון</summary>
    <div class="review-form">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
        <h4 style="margin:0;">הוספת ביקורת קהילתית</h4>
        <span style="font-size:11.5px;color:var(--muted);">
          ${cloud.enabled ? 'נשמר בענן Firebase (גלוי לקהילה)' : 'מצב מקומי (נשמר בדפדפן שלך)'}
        </span>
      </div>
      <div class="stars-input" id="starsInput">
        ${[1, 2, 3, 4, 5].map((n) => `<span data-v="${n}" class="active">★</span>`).join('')}
      </div>
      <input type="text" id="revAuthor" placeholder="שם / כינוי (אופציונלי)" value="${escapeHtml(defaultAuthor)}" />
      <label class="field-label">מתי שהית במלון? <input type="month" id="revStayMonth" min="2015-01" max="${currentMonth()}" required /></label>
      <textarea id="revText" rows="3" placeholder="איך היו החדרים, האוכל, הספא, הנגישות והשירות?"></textarea>
      <input type="file" id="revPhotos" accept="image/*" multiple />
      <div style="font-size:11.5px;color:var(--muted);">עד 4 תמונות (נדחסות אוטומטית לפני העלאה • נא לא להעלות מסמכים אישיים או ת"ז).</div>
      <button type="button" class="btn-primary" id="submitRevBtn">פרסם ביקורת</button>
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
    ? `<a class="ext-link" href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${linkLabel} ↗</a>`
    : '';

  if (!d || d.status !== 'ok') {
    const msg =
      d && d.status === 'not_found'
        ? 'לא נמצא עמוד תואם. אפשר לחפש ישירות באתר.'
        : d && d.status === 'error'
          ? 'הנתונים אינם זמינים כרגע. אפשר לקרוא ישירות באתר.'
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
  return parts.length ? parts.join('') : '<span class="r-none">ללא ביקורות</span>';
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
    img.onerror = () => img.closest('figure').remove();
  });
}

function renderExternal(h, data) {
  if (!activeModalHotel || activeModalHotel.id !== h.id) return;
  const strip = document.getElementById('extStrip');
  if (!strip) return;
  strip.innerHTML = EXT_SOURCES.map((src) => extCardHtml(src, data && data[src.key])).join('');
  renderExternalHero(h, data && data.google);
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
    const q = encodeURIComponent(h.name || '');
    data = {
      google: { status: 'link', url: `https://www.google.com/maps/search/?api=1&query=${q}` },
    };
  } else {
    externalCache.set(h.id, data);
    if (data.google && data.google.status === 'ok' && typeof data.google.rating === 'number') {
      googleRatings[h.id] = { rating: data.google.rating, count: data.google.count || 0 };
      refreshCardRating(h.id);
    }
  }
  renderExternal(h, data);
}

function openHotelModal(h) {
  activeModalHotel = h;
  const modal = document.getElementById('hotelModal');
  document.getElementById('mTitle').textContent = h.name;
  document.getElementById('mSub').textContent = `${h.regionRaw} • חברת תיירות: ${h.agency}`;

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

  const body = document.getElementById('mBody');
  body.innerHTML = `
    ${photoBlock}
    ${contactBlock}

    <section class="community-section">
      <div class="section-head">
        <h3>ביקורות קהילה</h3>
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
            : '<div style="font-size:13px;color:var(--muted);">עדיין אין ביקורות קהילה למלון זה. היו הראשונים לשתף!</div>'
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

    <div class="entitlement-box">
      <h3>מה הזכאות כוללת</h3>
      <div style="font-size:13.5px;line-height:1.6;">
        <strong>בסיס אירוח:</strong> ${escapeHtml(h.boardRaw)}<br/>
        <strong>סוגי זכאות מאושרים:</strong> ${(h.entitlements || []).map((e) => escapeHtml(e)).join(' • ')}<br/>
        <strong>הזמנה דרך:</strong> ${escapeHtml(h.agency)}
        ${h.notes ? `<br/><strong>הערות:</strong> ${escapeHtml(h.notes)}` : ''}
      </div>
    </div>

    <div style="font-size:14px;line-height:1.6;">${escapeHtml(h.shortDesc)}</div>

    ${onlineSummaryBlock}

    <div class="pros-cons">
      <div class="pc-box">
        <h4 style="color:#059669;">יתרונות בולטים</h4>
        <ul>${(h.pros || []).map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
      </div>
      <div class="pc-box">
        <h4 style="color:#dc2626;">נקודות לשים לב</h4>
        <ul>${(h.cons || []).map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>
      </div>
    </div>

    <button type="button" class="link-btn report-inaccuracy" id="reportInaccuracyBtn">✉️ מצאתם מידע שגוי על המלון? כתבו לנו</button>

  `;

  // Wire auth/verify buttons inside modal if present
  const modalSignInBtn = body.querySelector('#modalSignInBtn');
  if (modalSignInBtn) modalSignInBtn.onclick = signInWithGoogle;

  const modalVerifyBtn = body.querySelector('#modalVerifyBtn');
  if (modalVerifyBtn) modalVerifyBtn.onclick = openVerifyModal;

  wireReviewActions(body);
  const checkinBtn = body.querySelector('#checkinBtn');
  if (checkinBtn) checkinBtn.onclick = () => handleCheckin(h, checkinBtn);
  const reportInfoBtn = body.querySelector('#reportInaccuracyBtn');
  if (reportInfoBtn) reportInfoBtn.onclick = () => panels.openFeedback(h.id);

  // Wire review form if unlocked
  const starEls = body.querySelectorAll('#starsInput span');
  if (starEls.length) {
    starEls.forEach((el) => {
      el.onclick = () => {
        selectedRating = Number(el.dataset.v);
        starEls.forEach((s) => s.classList.toggle('active', Number(s.dataset.v) <= selectedRating));
      };
    });
  }

  const submitBtn = body.querySelector('#submitRevBtn');
  if (submitBtn) {
    submitBtn.onclick = async () => {
      const text = body.querySelector('#revText').value.trim();
      if (text.length < 5) {
        alert('נא לכתוב לפחות 5 תווים בביקורת');
        return;
      }
      if (text.length > 2000) {
        alert('אורך הביקורת המקסימלי הוא 2000 תווים');
        return;
      }
      const stayMonth = body.querySelector('#revStayMonth').value;
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(stayMonth) || stayMonth > currentMonth()) {
        alert('נא לבחור את החודש שבו שהית במלון');
        return;
      }
      const author = body.querySelector('#revAuthor').value.trim() || 'חבר קהילה';
      const files = Array.from(body.querySelector('#revPhotos').files).slice(0, 4);

      submitBtn.disabled = true;
      submitBtn.textContent = 'מעלה ביקורת...';

      try {
        if (cloud.enabled) {
          const uploadedUrls = [];
          for (let i = 0; i < files.length; i++) {
            const { blob } = await compressImageToBlob(files[i]);
            if (blob.size >= 3 * 1024 * 1024) {
              throw new Error('אחת התמונות גדולה מ-3MB גם לאחר דחיסה');
            }
            const filePath = `review-photos/${cloud.user.uid}/${h.id}_${Date.now()}_${i}.jpg`;
            const storageRef = cloud.sdk.ref(cloud.storage, filePath);
            await cloud.sdk.uploadBytes(storageRef, blob, { contentType: 'image/jpeg' });
            const downloadUrl = await cloud.sdk.getDownloadURL(storageRef);
            uploadedUrls.push(downloadUrl);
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
          openHotelModal(h);
        }
      } catch (err) {
        alert(`שגיאה בפרסום הביקורת: ${err?.message || err}`);
      } finally {
        submitBtn.disabled = false;
        submitBtn.textContent = 'פרסם ביקורת';
      }
    };
  }

  modal.classList.add('open');
  loadExternalReviews(h);
}

async function fetchPublicConfig() {
  try {
    const res = await fetch('/api/public-config', { cache: 'no-store' });
    if (res.ok) {
      const cfg = await res.json();
      if (cfg?.gatekeeper) {
        cloud.gatekeeper = { ...cloud.gatekeeper, ...cfg.gatekeeper };
      }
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
    const [appMod, authMod, fsMod, storageMod] = await Promise.all([
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-app.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-auth.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-firestore.js`),
      import(`https://www.gstatic.com/firebasejs/${FIREBASE_CDN_VERSION}/firebase-storage.js`),
    ]);

    const app = appMod.initializeApp(firebaseConfig);
    cloud.auth = authMod.getAuth(app);
    cloud.db = fsMod.getFirestore(app);
    cloud.storage = storageMod.getStorage(app);
    cloud.sdk = { ...authMod, ...fsMod, ...storageMod };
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
        if (activeModalHotel && document.getElementById('hotelModal').classList.contains('open')) {
          openHotelModal(activeModalHotel);
        }
      },
      (err) => {
        console.warn('Firestore reviews listener error:', err);
      }
    );

    // Verified stays (written only by the server)
    fsMod.onSnapshot(
      fsMod.collection(cloud.db, 'stays'),
      (snap) => {
        const next = {};
        snap.forEach((d) => {
          next[d.id] = d.data();
        });
        stays = next;
        if (activeModalHotel && document.getElementById('hotelModal').classList.contains('open')) {
          openHotelModal(activeModalHotel);
        }
        panels.refresh();
      },
      (err) => console.warn('Firestore stays listener error:', err)
    );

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
            renderAuthBar();
            panels.refresh();
            if (activeModalHotel && document.getElementById('hotelModal').classList.contains('open')) {
              openHotelModal(activeModalHotel);
            }
          },
          () => {
            cloud.verified = false;
            renderAuthBar();
          }
        );
      }
      renderAuthBar();
      if (activeModalHotel && document.getElementById('hotelModal').classList.contains('open')) {
        openHotelModal(activeModalHotel);
      }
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
  const active = ['regionSelect', 'boardSelect', 'agencySelect', 'entitlementSelect'].filter(
    (id) => document.getElementById(id).value
  ).length + ['glattOnly', 'newOnly'].filter((id) => document.getElementById(id).checked).length;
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

async function bootstrap() {
  // Wire modal close handlers
  document.getElementById('closeModal').onclick = () => {
    document.getElementById('hotelModal').classList.remove('open');
    activeModalHotel = null;
  };
  document.getElementById('hotelModal').onclick = (e) => {
    if (e.target.id === 'hotelModal') {
      document.getElementById('hotelModal').classList.remove('open');
      activeModalHotel = null;
    }
  };

  document.getElementById('closeVerifyModal').onclick = () =>
    document.getElementById('verifyModal').classList.remove('open');
  document.getElementById('verifyModal').onclick = (e) => {
    if (e.target.id === 'verifyModal') {
      document.getElementById('verifyModal').classList.remove('open');
    }
  };
  document.getElementById('verifyForm').addEventListener('submit', handleVerifySubmit);

  initDisclaimer();
  initFiltersToggle();
  panels.init();

  ['searchInput', 'regionSelect', 'boardSelect', 'agencySelect', 'entitlementSelect', 'glattOnly', 'newOnly'].forEach(
    (id) => document.getElementById(id).addEventListener('input', render)
  );

  // Load single source of truth hotel dataset
  const resp = await fetch('./data/hotels.json');
  HOTELS = await resp.json();
  populateEntitlementFilters();
  reviewsByHotel = loadLocalReviews();
  render();
  loadGoogleRatings();

  await initFirebaseIfConfigured();
}

bootstrap();
