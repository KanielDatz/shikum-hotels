/**
 * Full-screen panels: "My list", "My reviews", admin panel, and the feedback inbox form.
 * Dependencies are injected from app.js so this module holds no data of its own.
 */

const FEEDBACK_TYPES = {
  inaccuracy: 'אי-דיוק במידע על מלון',
  hotel_added: 'מלון חדש שהצטרף לרשימה',
  hotel_removed: 'מלון שירד מהרשימה',
  other: 'אחר',
};

const FEEDBACK_STATUS = {
  new: 'חדשה',
  in_progress: 'בטיפול',
  done: 'טופלה',
  rejected: 'נדחתה',
};

function toMillis(ts) {
  if (!ts) return 0;
  const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  return d.getTime() || 0;
}

function toDateText(ts) {
  if (!ts) return '';
  const d = typeof ts.toDate === 'function' ? ts.toDate() : new Date(ts);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('he-IL');
}

export function createPanels(deps) {
  const { cloud, getHotels, getAllReviews, reviewItemHtml, wireReviewActions, escapeHtml, openHotelModal, currentMonth, signIn, onClose, saved, savedUi } = deps;

  let current = null; // { kind: 'saved' | 'mine' | 'admin' | 'feedback', tab?, hotelId? }
  const modal = () => document.getElementById('panelModal');
  const bodyEl = () => document.getElementById('pBody');

  function open(kind, title, extra = {}) {
    current = { kind, ...extra };
    document.getElementById('pTitle').textContent = title;
    modal().classList.add('open');
    document.getElementById('hotelModal').classList.remove('open');
  }

  /** Hides the panel without returning to the hotel it was opened from. */
  function dismiss() {
    current = null;
    modal().classList.remove('open');
  }

  function close() {
    dismiss();
    if (typeof onClose === 'function') onClose();
  }

  function hotelName(id) {
    const h = getHotels().find((x) => Number(x.id) === Number(id));
    return h ? h.name : '';
  }

  function needsCloudHtml() {
    if (!cloud.enabled) return '<div class="panel-empty">אפשרות זו זמינה רק כשהאתר מחובר לענן (Firebase).</div>';
    if (!cloud.user) {
      return `<div class="panel-empty" style="text-align:start;">
        <p><strong>עוד רגע — הנה בדיוק למה מתחברים:</strong></p>
        <p>גלישה, חיפוש וקריאת ביקורות פתוחים לכולם בלי התחברות. התחברות עם Google נדרשת רק כדי לשלוח פנייה, לכתוב ביקורת או לשמור מלונות — כדי למנוע ספאם, וכדי שתוכלו לעקוב אחרי הפנייה ולערוך או למחוק את מה שכתבתם. נשמרים רק שם התצוגה ומזהה החשבון. לא מבקשים תעודת זהות, תעודת נכה או מידע רפואי.</p>
        <p>אחרי ההתחברות תחזרו בדיוק לטופס הזה, עם המלון שבחרתם.</p>
        <button type="button" class="btn-primary" id="panelSignIn">התחברות עם Google — וחוזרים לכאן</button>
      </div>`;
    }
    return '';
  }

  function wireSignIn() {
    const b = document.getElementById('panelSignIn');
    if (b) b.onclick = signIn;
  }

  // ---------------------------------------------------------------- My list
  function openSaved(tab = 'all') {
    open('saved', 'הרשימה שלי', { tab });
    renderSaved();
  }

  function savedLists() {
    const all = getHotels().filter((h) => saved.has(h.id)).sort((a, b) => a.name.localeCompare(b.name, 'he'));
    return {
      all: ['הכול', all],
      favorite: ['מועדפים', all.filter((h) => saved.get(h.id).favorite)],
      wish: ['רוצה לבקר', all.filter((h) => saved.get(h.id).wish)],
    };
  }

  function renderSaved() {
    const gate = needsCloudHtml();
    if (gate) {
      bodyEl().innerHTML = gate;
      wireSignIn();
      return;
    }
    const lists = savedLists();
    const items = lists[current.tab][1];
    current.shown = `${saved.state()}:${items.map((h) => h.id)}`;
    const empty = {
      loading: 'טוען...',
      error: 'לא הצלחנו לטעון את הרשימה. נסו שוב מאוחר יותר.',
    }[saved.state()] || (lists.all[1].length ? 'אין כאן מלונות.' : 'עדיין לא שמרתם מלונות. פתחו מלון ולחצו על ״מועדפים״ או על ״רוצה לבקר״.');
    bodyEl().innerHTML = `
      <div class="panel-tabs">${Object.entries(lists)
        .map(([k, [label, l]]) => `<button type="button" data-tab="${k}" class="panel-tab ${k === current.tab ? 'active' : ''}">${label} (<span>${l.length}</span>)</button>`)
        .join('')}</div>
      <div class="panel-list">${
        items.length
          ? items
              .map(
                (h) => `
          <div class="saved-item">
            <button type="button" class="saved-open" data-open="${Number(h.id)}">${escapeHtml(h.name)}</button>
            <div class="saved-sub">${escapeHtml(h.primaryRegion)} • ${escapeHtml(h.boardType)} • ${escapeHtml(h.agency)}</div>
            <div class="saved-box" data-box="${Number(h.id)}"></div>
          </div>`
              )
              .join('')
          : `<div class="panel-empty">${empty}</div>`
      }</div>
      <p class="saved-private">הרשימה וההערות פרטיות: משתמשים אחרים לא רואים אותן, וגם לא פאנל הניהול.</p>`;
    bodyEl().querySelectorAll('[data-tab]').forEach((b) => {
      b.onclick = () => openSaved(b.dataset.tab);
    });
    bodyEl().querySelectorAll('[data-open]').forEach((b) => {
      b.onclick = () => openHotelById(b.dataset.open);
    });
    bodyEl().querySelectorAll('[data-box]').forEach((box) => savedUi.mount(box, box.dataset.box));
  }

  /** The saved list changed. Rebuilds only when other hotels should show, and never over a note being written. */
  function refreshSaved() {
    if (current?.kind !== 'saved') return;
    if (!cloud.user) return renderSaved();
    const lists = savedLists();
    const same = current.shown === `${saved.state()}:${lists[current.tab][1].map((h) => h.id)}`;
    if (!same && ![...bodyEl().querySelectorAll('[data-box]')].some(savedUi.isEditing)) return renderSaved();
    bodyEl().querySelectorAll('[data-tab] span').forEach((el) => {
      el.textContent = lists[el.parentElement.dataset.tab][1].length;
    });
  }

  // ---------------------------------------------------------------- My reviews
  async function renderMine() {
    const gate = needsCloudHtml();
    if (gate) {
      bodyEl().innerHTML = gate;
      wireSignIn();
      return;
    }
    const mine = getAllReviews().filter((r) => r.userId === cloud.user.uid);
    bodyEl().innerHTML = `
      <section>
        <h3 class="panel-h">הביקורות שלי (${mine.length})</h3>
        <div class="panel-list" id="myReviewsList">
          ${
            mine.length
              ? mine
                  .map(
                    (r) => `
              <div class="mine-item" data-rev-id="${escapeHtml(r.id)}">
                ${reviewItemHtml(r, { showHotel: true })}
                <button type="button" class="btn-edit-rev link-btn" data-rev-id="${escapeHtml(r.id)}">✏️ עריכה</button>
              </div>`
                  )
                  .join('')
              : '<div class="panel-empty">עדיין לא כתבת ביקורות. פתחו מלון במפה כדי לכתוב.</div>'
          }
        </div>
      </section>
      <section>
        <h3 class="panel-h">הפניות שלי</h3>
        <div class="panel-list" id="myFeedbackList"><div class="panel-empty">טוען...</div></div>
        <button type="button" class="link-btn" id="newFeedbackBtn">✉️ פנייה חדשה</button>
      </section>
    `;
    wireReviewActions(bodyEl());
    bodyEl().querySelectorAll('.btn-edit-rev').forEach((btn) => {
      btn.onclick = () => openEditForm(mine.find((r) => r.id === btn.dataset.revId), btn.closest('.mine-item'));
    });
    document.getElementById('newFeedbackBtn').onclick = () => openFeedback();

    try {
      const { getDocs, query, collection, where } = cloud.sdk;
      const snap = await getDocs(query(collection(cloud.db, 'feedback'), where('userId', '==', cloud.user.uid)));
      const items = [];
      snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
      items.sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
      const list = document.getElementById('myFeedbackList');
      if (!list) return;
      list.innerHTML = items.length
        ? items
            .map(
              (f) => `
          <div class="fb-item">
            <div class="fb-head"><strong>${escapeHtml(FEEDBACK_TYPES[f.type] || f.type)}</strong>
              <span class="fb-status ${escapeHtml(f.status)}">${escapeHtml(FEEDBACK_STATUS[f.status] || f.status)}</span></div>
            ${f.hotelId ? `<div class="fb-hotel">${escapeHtml(hotelName(f.hotelId))}</div>` : ''}
            <div class="fb-msg">${escapeHtml(f.message)}</div>
            ${f.adminNote ? `<div class="fb-note">תשובת הצוות: ${escapeHtml(f.adminNote)}</div>` : ''}
            <div class="fb-date">${escapeHtml(toDateText(f.createdAt))}</div>
          </div>`
            )
            .join('')
        : '<div class="panel-empty">לא שלחת פניות.</div>';
    } catch (err) {
      const list = document.getElementById('myFeedbackList');
      if (list) list.innerHTML = `<div class="panel-empty">לא ניתן לטעון פניות: ${escapeHtml(err?.message || err)}</div>`;
    }
  }

  function openEditForm(r, container) {
    if (!r || !container) return;
    let rating = Number(r.rating || 5);
    container.innerHTML = `
      <div class="review-form">
        <strong>${escapeHtml(hotelName(r.hotelId))}</strong>
        <div class="stars-input" role="radiogroup" aria-label="הדירוג שלכם">${[1, 2, 3, 4, 5]
          .map((n) => `<button type="button" data-v="${n}" class="${n <= rating ? 'active' : ''}" role="radio" aria-checked="${n === rating}" aria-label="${n} כוכבים">★</button>`)
          .join('')}</div>
        <label class="field-label">מתי שהית במלון? <input type="month" class="ed-month" min="2015-01" max="${currentMonth()}" value="${escapeHtml(r.stayMonth || '')}" /></label>
        <textarea class="ed-text" rows="4" maxlength="2000" aria-label="טקסט הביקורת">${escapeHtml(r.text)}</textarea>
        <div class="row-btns">
          <button type="button" class="btn-primary ed-save">שמירה</button>
          <button type="button" class="btn-auth-ghost ed-cancel">ביטול</button>
        </div>
      </div>`;
    const stars = container.querySelectorAll('.stars-input button');
    stars.forEach((el) => {
      el.onclick = () => {
        rating = Number(el.dataset.v);
        stars.forEach((s) => {
          s.classList.toggle('active', Number(s.dataset.v) <= rating);
          s.setAttribute('aria-checked', String(Number(s.dataset.v) === rating));
        });
      };
    });
    container.querySelector('.ed-cancel').onclick = () => renderMine();
    container.querySelector('.ed-save').onclick = async () => {
      const text = container.querySelector('.ed-text').value.trim();
      const stayMonth = container.querySelector('.ed-month').value;
      if (text.length < 5 || text.length > 2000) return alert('הביקורת צריכה להכיל 5 עד 2000 תווים');
      if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(stayMonth) || stayMonth > currentMonth()) {
        return alert('נא לבחור את החודש שבו שהית במלון');
      }
      try {
        await cloud.sdk.updateDoc(cloud.sdk.doc(cloud.db, 'reviews', r.id), {
          text,
          rating,
          stayMonth,
          updatedAt: cloud.sdk.serverTimestamp(),
        });
        renderMine();
      } catch (err) {
        alert(`השמירה נכשלה: ${err?.message || err}`);
      }
    };
  }

  // ------------------------------------------------------------------ Feedback
  function openFeedback(hotelId = null) {
    open('feedback', 'פנייה / עדכון לצוות', { hotelId });
    renderFeedbackForm();
  }

  function renderFeedbackForm() {
    const gate = needsCloudHtml();
    if (gate) {
      bodyEl().innerHTML = gate;
      wireSignIn();
      return;
    }
    const hotels = [...getHotels()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
    bodyEl().innerHTML = `
      <form class="review-form" id="feedbackForm">
        <p class="panel-intro">מצאתם מידע שגוי, מלון שהצטרף לרשימה או ירד ממנה? כתבו לנו ונעדכן. הפנייה גלויה רק לכם ולמנהלי הקהילה, ואפשר לעקוב אחרי הסטטוס שלה ב״הביקורות שלי״. נא לא לכלול פרטים אישיים או רפואיים.</p>
        <label class="field-label">סוג הפנייה
          <select id="fbType">${Object.entries(FEEDBACK_TYPES)
            .map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`)
            .join('')}</select>
        </label>
        <label class="field-label">מלון (אם רלוונטי)
          <select id="fbHotel"><option value="">— ללא / מלון שלא ברשימה —</option>${hotels
            .map((h) => `<option value="${h.id}" ${Number(current?.hotelId) === Number(h.id) ? 'selected' : ''}>${escapeHtml(h.name)}</option>`)
            .join('')}</select>
        </label>
        <label class="field-label">הפרטים
          <textarea id="fbMessage" rows="5" maxlength="2000" placeholder="מה לא מדויק? אם מדובר במלון חדש, ציינו שם, עיר וחברת תיירות." required></textarea>
        </label>
        <label class="field-label">דרך ליצירת קשר (אופציונלי)
          <input type="text" id="fbContact" maxlength="200" placeholder="אימייל או טלפון, אם תרצו שנחזור אליכם" />
        </label>
        <button type="submit" class="btn-primary">שליחה</button>
      </form>`;
    if (current?.hotelId) document.getElementById('fbType').value = 'inaccuracy';
    document.getElementById('feedbackForm').onsubmit = async (e) => {
      e.preventDefault();
      const message = document.getElementById('fbMessage').value.trim();
      if (message.length < 5) return alert('כמעט שם: נא לכתוב לפחות 5 תווים בפרטי הפנייה, כדי שנבין מה לתקן.');
      const hotelVal = document.getElementById('fbHotel').value;
      const btn = e.target.querySelector('button[type="submit"]');
      btn.disabled = true;
      try {
        await cloud.sdk.addDoc(cloud.sdk.collection(cloud.db, 'feedback'), {
          type: document.getElementById('fbType').value,
          hotelId: hotelVal ? Number(hotelVal) : null,
          message,
          contact: document.getElementById('fbContact').value.trim().slice(0, 200),
          userId: cloud.user.uid,
          userName: cloud.user.displayName || '',
          status: 'new',
          createdAt: cloud.sdk.serverTimestamp(),
        });
        if (current) current.sent = true; // keep the confirmation when live data refreshes
        bodyEl().innerHTML = '<div class="panel-empty"><p>✓ הפנייה נשלחה. תודה!</p><p>אפשר לעקוב אחרי הסטטוס ב"הביקורות שלי".</p></div>';
      } catch (err) {
        alert(`הפנייה לא נשלחה: ${err?.message || err}. הטקסט נשאר בטופס — אפשר לנסות שוב.`);
        btn.disabled = false;
      }
    };
  }

  // --------------------------------------------------------------------- Admin
  function openAdmin(tab = 'feedback') {
    open('admin', 'פאנל ניהול', { tab });
    renderAdmin();
  }

  async function renderAdmin() {
    if (!cloud.isAdmin) {
      bodyEl().innerHTML = '<div class="panel-empty">אין הרשאת ניהול.</div>';
      return;
    }
    const tab = current.tab;
    const tabs = { feedback: 'פניות', reports: 'דיווחים', reviews: 'ביקורות', codes: 'קודים' };
    bodyEl().innerHTML = `
      <div class="panel-tabs">${Object.entries(tabs)
        .map(([k, v]) => `<button type="button" class="panel-tab ${k === tab ? 'active' : ''}" data-tab="${k}">${v}</button>`)
        .join('')}</div>
      <div id="adminTabBody"><div class="panel-empty">טוען...</div></div>`;
    bodyEl().querySelectorAll('.panel-tab').forEach((b) => {
      b.onclick = () => {
        current.tab = b.dataset.tab;
        renderAdmin();
      };
    });
    const target = document.getElementById('adminTabBody');
    try {
      if (tab === 'feedback') await renderAdminFeedback(target);
      else if (tab === 'reports') await renderAdminReports(target);
      else if (tab === 'codes') await renderAdminCodes(target);
      else renderAdminReviews(target);
    } catch (err) {
      target.innerHTML = `<div class="panel-empty">שגיאה בטעינה: ${escapeHtml(err?.message || err)}</div>`;
    }
  }

  async function renderAdminFeedback(target) {
    const { getDocs, query, collection, orderBy } = cloud.sdk;
    const snap = await getDocs(query(collection(cloud.db, 'feedback'), orderBy('createdAt', 'desc')));
    const items = [];
    snap.forEach((d) => items.push({ id: d.id, ...d.data() }));
    const openCount = items.filter((f) => f.status === 'new' || f.status === 'in_progress').length;
    target.innerHTML = `
      <div class="panel-sub">${items.length} פניות • ${openCount} פתוחות</div>
      <div class="panel-list">${
        items.length
          ? items
              .map(
                (f) => `
        <div class="fb-item" data-id="${escapeHtml(f.id)}">
          <div class="fb-head"><strong>${escapeHtml(FEEDBACK_TYPES[f.type] || f.type)}</strong>
            <span class="fb-status ${escapeHtml(f.status)}">${escapeHtml(FEEDBACK_STATUS[f.status] || f.status)}</span></div>
          ${f.hotelId ? `<button type="button" class="link-btn fb-hotel" data-hotel-id="${Number(f.hotelId)}">${escapeHtml(hotelName(f.hotelId))}</button>` : ''}
          <div class="fb-msg">${escapeHtml(f.message)}</div>
          <div class="fb-date">${escapeHtml(f.userName || '')}${f.contact ? ` • ${escapeHtml(f.contact)}` : ''} • ${escapeHtml(toDateText(f.createdAt))}</div>
          <div class="fb-admin">
            <select class="fb-status-sel">${Object.entries(FEEDBACK_STATUS)
              .map(([k, v]) => `<option value="${k}" ${k === f.status ? 'selected' : ''}>${v}</option>`)
              .join('')}</select>
            <input type="text" class="fb-note-in" maxlength="500" placeholder="תשובה / הערה למשתמש" value="${escapeHtml(f.adminNote || '')}" />
            <button type="button" class="btn-auth fb-save">שמירה</button>
            <button type="button" class="btn-del-rev fb-del">מחק</button>
          </div>
        </div>`
              )
              .join('')
          : '<div class="panel-empty">אין פניות.</div>'
      }</div>`;
    target.querySelectorAll('.fb-item').forEach((el) => {
      const ref = cloud.sdk.doc(cloud.db, 'feedback', el.dataset.id);
      el.querySelector('.fb-save').onclick = async () => {
        try {
          await cloud.sdk.updateDoc(ref, {
            status: el.querySelector('.fb-status-sel').value,
            adminNote: el.querySelector('.fb-note-in').value.trim(),
            updatedAt: cloud.sdk.serverTimestamp(),
          });
          renderAdmin();
        } catch (err) {
          alert(`השמירה נכשלה: ${err?.message || err}`);
        }
      };
      el.querySelector('.fb-del').onclick = async () => {
        if (!confirm('למחוק את הפנייה?')) return;
        try {
          await cloud.sdk.deleteDoc(ref);
          renderAdmin();
        } catch (err) {
          alert(`המחיקה נכשלה: ${err?.message || err}`);
        }
      };
      const hb = el.querySelector('.fb-hotel');
      if (hb) hb.onclick = () => openHotelById(hb.dataset.hotelId);
    });
  }

  async function renderAdminReports(target) {
    const { getDocs, collection } = cloud.sdk;
    const snap = await getDocs(collection(cloud.db, 'reports'));
    const byReview = new Map();
    snap.forEach((d) => {
      const r = { id: d.id, ...d.data() };
      if (!byReview.has(r.reviewId)) byReview.set(r.reviewId, []);
      byReview.get(r.reviewId).push(r);
    });
    const reviews = getAllReviews();
    const groups = [...byReview.entries()].sort((a, b) => b[1].length - a[1].length);
    target.innerHTML = `
      <div class="panel-sub">${groups.length} ביקורות שדווחו</div>
      <div class="panel-list">${
        groups.length
          ? groups
              .map(([reviewId, reps]) => {
                const rev = reviews.find((r) => r.id === reviewId);
                return `
            <div class="report-group" data-review-id="${escapeHtml(reviewId)}">
              <div class="panel-sub">דווחה ${reps.length} פעמים${reps.some((x) => x.reason) ? ':' : ''}
                ${reps
                  .filter((x) => x.reason)
                  .map((x) => `<div class="report-reason">"${escapeHtml(x.reason)}"</div>`)
                  .join('')}
              </div>
              ${rev ? reviewItemHtml(rev, { showHotel: true }) : '<div class="panel-empty">הביקורת כבר נמחקה.</div>'}
              <button type="button" class="link-btn rep-dismiss">סגירת הדיווחים (הביקורת תקינה)</button>
            </div>`;
              })
              .join('')
          : '<div class="panel-empty">אין דיווחים פתוחים.</div>'
      }</div>`;
    wireReviewActions(target);
    target.querySelectorAll('.report-group').forEach((el) => {
      el.querySelector('.rep-dismiss').onclick = async () => {
        const reps = byReview.get(el.dataset.reviewId) || [];
        await Promise.all(reps.map((x) => cloud.sdk.deleteDoc(cloud.sdk.doc(cloud.db, 'reports', x.id))));
        renderAdmin();
      };
    });
  }

  function renderAdminReviews(target) {
    const onlyUnverified = Boolean(current.onlyUnverified);
    let reviews = getAllReviews();
    const unverifiedCount = reviews.filter((r) => !deps.stayFor(r.userId, r.hotelId)).length;
    if (onlyUnverified) reviews = reviews.filter((r) => !deps.stayFor(r.userId, r.hotelId));
    target.innerHTML = `
      <label class="panel-sub"><input type="checkbox" id="onlyUnverified" ${onlyUnverified ? 'checked' : ''} /> רק ביקורות לא מאומתות (${unverifiedCount})</label>
      <div class="panel-list">${
        reviews.length ? reviews.map((r) => reviewItemHtml(r, { showHotel: true })).join('') : '<div class="panel-empty">אין ביקורות.</div>'
      }</div>`;
    document.getElementById('onlyUnverified').onchange = (e) => {
      current.onlyUnverified = e.target.checked;
      renderAdminReviews(target);
    };
    wireReviewActions(target);
  }

  /** Community invite codes: one per community, with how many members joined with each. */
  async function renderAdminCodes(target) {
    const send = async (body) => {
      const { ok, data } = await deps.apiPost('/api/admin-codes', body);
      if (!ok) throw new Error(data.error || 'הפעולה נכשלה. נסו שוב.');
      return data.codes;
    };
    const draw = (codes) => {
      const total = codes.reduce((n, c) => n + c.joins, 0);
      target.innerHTML = `
        <div class="panel-sub">${total} חברים הצטרפו עם קוד. נשמר רק המספר הכולל לכל קהילה, לא מי הצטרף מאיפה.</div>
        <form id="codeForm" class="code-form">
          <input type="text" id="codeLabel" maxlength="40" required aria-label="שם הקהילה" placeholder="שם הקהילה, למשל: וואטסאפ דרום" />
          <input type="text" id="codeText" minlength="5" maxlength="40" required autocomplete="off" aria-label="קוד" placeholder="קוד, לפחות 5 תווים" />
          <button type="submit" class="btn-auth">הוספת קוד</button>
          <div id="codeErr" class="code-err" role="alert"></div>
        </form>
        <div class="panel-list">${
          codes.length
            ? codes
                .map(
                  (c) => `
          <div class="fb-item code-item ${c.active ? '' : 'paused'}" data-id="${escapeHtml(c.id)}">
            <div class="fb-head"><strong>${escapeHtml(c.label)}</strong><span class="code-joins">${Number(c.joins)} הצטרפו</span></div>
            ${c.code ? `<div>קוד: <bdi class="code-text">${escapeHtml(c.code)}</bdi>${c.active ? '' : ' (מושהה)'}</div>` : ''}
            ${
              c.id === 'default'
                ? ''
                : `<div class="review-actions">
              <button type="button" class="btn-report code-toggle">${c.active ? 'השהיה' : 'הפעלה מחדש'}</button>
              ${c.joins ? '' : '<button type="button" class="btn-del-rev code-del">מחיקה</button>'}
            </div>`
            }
          </div>`
                )
                .join('')
            : '<div class="panel-empty">עדיין אין קודים. הוסיפו קוד לכל קהילה ושתפו אותו רק בה.</div>'
        }</div>`;
      const run = async (btn, body) => {
        btn.disabled = true;
        try {
          draw(await send(body));
        } catch (err) {
          btn.disabled = false;
          target.querySelector('#codeErr').textContent = err.message;
        }
      };
      const form = target.querySelector('#codeForm');
      form.onsubmit = (e) => {
        e.preventDefault();
        run(form.querySelector('button'), {
          action: 'add',
          label: target.querySelector('#codeLabel').value,
          code: target.querySelector('#codeText').value,
        });
      };
      target.querySelectorAll('.code-item').forEach((el) => {
        const c = codes.find((x) => x.id === el.dataset.id);
        const toggle = el.querySelector('.code-toggle');
        if (toggle) toggle.onclick = () => run(toggle, { action: 'setActive', id: c.id, active: !c.active });
        const del = el.querySelector('.code-del');
        if (del) del.onclick = () => confirm(`למחוק את הקוד של "${c.label}"?`) && run(del, { action: 'remove', id: c.id });
      });
    };
    draw(await send({ action: 'list' }));
  }

  function openHotelById(id) {
    const h = getHotels().find((x) => String(x.id) === String(id));
    if (h) {
      dismiss();
      openHotelModal(h);
    }
  }

  // ------------------------------------------------------------------- Public
  function init() {
    document.getElementById('closePanel').onclick = close;
    modal().onclick = (e) => {
      if (e.target === modal()) close();
    };
    const fb = document.getElementById('footerFeedbackBtn');
    if (fb) fb.onclick = () => openFeedback();
  }

  /** Re-render when live data (reviews, stays, auth) changes. */
  function refresh() {
    if (!current) return;
    if (current.kind === 'mine' && !document.querySelector('#pBody .ed-text')) renderMine();
    if (current.kind === 'admin' && current.tab !== 'feedback' && current.tab !== 'codes') renderAdmin();
    if (current.kind === 'feedback' && !current.sent && !document.getElementById('fbMessage')?.value) renderFeedbackForm();
  }

  return {
    init,
    refresh,
    openFeedback,
    openAdmin,
    openSaved: () => openSaved(),
    refreshSaved,
    openMine: () => {
      open('mine', 'הביקורות והפניות שלי');
      renderMine();
    },
    // Links inside review items in panels open hotels; close the panel first.
    beforeOpenHotel: dismiss,
    dismiss,
  };
}
