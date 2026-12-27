/**
 * A signed-in member's private list: favorites, hotels to visit and notes to self.
 * One Firestore document per hotel, saved/{uid}_{hotelId}. Only its owner can read it.
 */

const NOTE_MAX = 1000;
const EMPTY = { favorite: false, wish: false, note: '' };
const isEmpty = (e) => !e.favorite && !e.wish && !e.note;

export function createSavedStore({ cloud, onChange }) {
  let entries = {}; // hotelId -> { favorite, wish, note }
  let uid = '';
  let state = 'off'; // off | loading | ready | error
  let unsubscribe = null;

  const get = (id) => entries[id] || EMPTY;

  /** Follows the signed-in user. Safe to call on every auth change. */
  function watch() {
    const next = cloud.user?.uid || '';
    if (next === uid) return;
    uid = next;
    unsubscribe?.();
    unsubscribe = null;
    entries = {};
    state = uid ? 'loading' : 'off';
    onChange();
    if (!uid) return;
    const { collection, query, where, onSnapshot } = cloud.sdk;
    unsubscribe = onSnapshot(
      query(collection(cloud.db, 'saved'), where('userId', '==', uid)),
      (snap) => {
        const loaded = {};
        snap.forEach((d) => {
          const v = d.data();
          loaded[v.hotelId] = { favorite: v.favorite === true, wish: v.wish === true, note: String(v.note || '') };
        });
        entries = loaded;
        state = 'ready';
        onChange();
      },
      (err) => {
        console.warn('Firestore saved listener error:', err);
        state = 'error';
        onChange();
      }
    );
  }

  /** Changes some of { favorite, wish, note } for one hotel. Shown at once, undone if saving fails. */
  async function set(hotelId, change) {
    if (state === 'loading') throw new Error('עוד רגע, טוענים את הרשימה שלכם. נסו שוב.');
    if (state !== 'ready') throw new Error('השמירה לא זמינה כרגע. נסו שוב מאוחר יותר.');
    const id = Number(hotelId);
    const before = get(id);
    const patch = { ...change };
    if ('note' in patch) patch.note = String(patch.note).trim().slice(0, NOTE_MAX);
    const after = { ...before, ...patch };
    const { doc, setDoc, deleteDoc, serverTimestamp } = cloud.sdk;
    const owner = uid;
    const ref = doc(cloud.db, 'saved', `${owner}_${id}`);
    const show = (entry) => {
      if (uid !== owner) return; // signed out or switched accounts meanwhile
      entries = { ...entries, [id]: entry };
      if (isEmpty(entry)) delete entries[id];
      onChange();
    };
    show(after);
    try {
      if (!isEmpty(after)) {
        await setDoc(ref, { userId: owner, hotelId: id, ...patch, updatedAt: serverTimestamp() }, { merge: true });
      } else if (!isEmpty(before)) {
        await deleteDoc(ref);
      }
    } catch (err) {
      show(before);
      throw err;
    }
  }

  return { watch, set, get, has: (id) => !isEmpty(get(id)), ids: () => Object.keys(entries).map(Number), state: () => state };
}

const FLAGS = {
  favorite: { icon: '❤', label: 'מועדפים' },
  wish: { icon: '📌', label: 'רוצה לבקר' },
};

/** The save buttons and note, shown inside a hotel and in "my list". */
export function createSavedUi({ cloud, store, signIn, onEditEnd }) {
  let wanted = null; // { hotelId, field }: what a signed-out visitor pressed

  const status = (box, text) => {
    box.querySelector('.saved-status').textContent = text;
  };

  async function save(box, change, done) {
    status(box, '');
    try {
      await store.set(box.dataset.savedHotel, change);
      status(box, done);
      return true;
    } catch (err) {
      const known = store.state() !== 'ready';
      status(box, known ? err.message : 'לא הצלחנו לשמור. בדקו את החיבור ונסו שוב.');
      return false;
    }
  }

  function editNote(box, open) {
    const editor = box.querySelector('.saved-editor');
    const input = box.querySelector('textarea');
    editor.hidden = !open;
    input.value = store.get(box.dataset.savedHotel).note;
    paint(box);
    if (open) input.focus();
    else onEditEnd();
  }

  function press(box, field) {
    if (!cloud.user) {
      wanted = { hotelId: box.dataset.savedHotel, field };
      box.querySelector('.saved-gate').hidden = false;
      return;
    }
    const entry = store.get(box.dataset.savedHotel);
    if (field === 'note') return editNote(box, box.querySelector('.saved-editor').hidden);
    save(box, { [field]: !entry[field] }, entry[field] ? 'הוסר מהרשימה.' : 'נשמר ברשימה שלכם.');
  }

  /** Matches a box to the saved data without touching a note being written. */
  function paint(box) {
    const entry = store.get(box.dataset.savedHotel);
    const editing = !box.querySelector('.saved-editor').hidden;
    box.querySelectorAll('[data-field]').forEach((b) => {
      const f = b.dataset.field;
      if (f === 'note') {
        b.setAttribute('aria-expanded', String(editing));
      } else {
        b.setAttribute('aria-pressed', String(entry[f]));
      }
    });
    const text = box.querySelector('.saved-note');
    text.textContent = entry.note;
    text.hidden = !entry.note || editing;
    if (cloud.user) box.querySelector('.saved-gate').hidden = true;
  }

  function mount(box, hotelId) {
    box.hidden = !cloud.enabled;
    box.dataset.savedHotel = String(hotelId);
    box.innerHTML = `
      <div class="saved-row">
        ${Object.entries(FLAGS)
          .map(([f, { icon, label }]) => `<button type="button" data-field="${f}" aria-pressed="false"><span aria-hidden="true">${icon}</span> ${label}</button>`)
          .join('')}
        <button type="button" data-field="note" aria-expanded="false" title="הערה לעצמי"><span aria-hidden="true">📝</span> הערה</button>
      </div>
      <p class="saved-note" hidden></p>
      <div class="saved-editor" hidden>
        <textarea rows="3" maxlength="${NOTE_MAX}" aria-label="הערה לעצמי" placeholder="למשל: לבקש חדר בקומה נמוכה"></textarea>
        <p>רק אתם רואים את ההערה. עדיף לא לכתוב בה מידע רפואי או מספרים מזהים.</p>
        <div class="saved-row">
          <button type="button" class="saved-ok">שמירת ההערה</button>
          <button type="button" class="saved-cancel">ביטול</button>
        </div>
      </div>
      <div class="saved-gate" hidden>
        <p>כדי לשמור מלונות והערות צריך להתחבר עם Google. הרשימה פרטית ורק אתם רואים אותה.</p>
        <button type="button" class="saved-ok">התחברות ושמירה</button>
      </div>
      <p class="saved-status" role="status"></p>`;
    box.querySelectorAll('[data-field]').forEach((b) => {
      b.onclick = () => press(box, b.dataset.field);
    });
    box.querySelector('.saved-editor .saved-ok').onclick = async () => {
      const note = box.querySelector('textarea').value;
      if (await save(box, { note }, note.trim() ? 'ההערה נשמרה.' : 'ההערה נמחקה.')) editNote(box, false);
    };
    box.querySelector('.saved-cancel').onclick = () => editNote(box, false);
    box.querySelector('.saved-gate .saved-ok').onclick = async () => {
      await signIn();
      if (!cloud.user && !cloud.auth?.currentUser) wanted = null;
    };
    paint(box);
  }

  /** Call after every change: refreshes open boxes and finishes a save that waited for sign-in. */
  function refresh() {
    document.querySelectorAll('[data-saved-hotel]').forEach(paint);
    if (!wanted || store.state() !== 'ready') return;
    const { hotelId, field } = wanted;
    wanted = null;
    const box = document.querySelector(`[data-saved-hotel="${hotelId}"]`);
    if (!box) return;
    if (field === 'note') editNote(box, true);
    else save(box, { [field]: true }, 'נשמר ברשימה שלכם.');
  }

  const isEditing = (box) => Boolean(box && box.querySelector('.saved-editor') && !box.querySelector('.saved-editor').hidden);
  const marksHtml = (id) =>
    Object.entries(FLAGS)
      .filter(([f]) => store.get(id)[f])
      .map(([, { icon, label }]) => `<span role="img" aria-label="${label}" title="${label}">${icon}</span>`)
      .join('') + (store.get(id).note ? '<span role="img" aria-label="יש הערה" title="יש הערה">📝</span>' : '');

  return { mount, refresh, isEditing, marksHtml };
}
