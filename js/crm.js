/* ============================================================
   הורייזון פסגות גרופ — crm.js  (module)
   פאנל ניהול: לידים (ריבוי משתמשים, כרטיס ליד, חיפוש, דוחות,
   ייצוא, פולו-אפ) · עסקאות · מאמרים (בגל הבא)
   ============================================================ */
import { firebaseConfig, isConfigured } from '/js/firebase-config.js?v=20261103a';
import { SERVICE_TYPES, buildItems, serviceLabel, docCatalog, storagePath, safeSeg } from '/js/case-templates.js?v=20261103a';
import { initTasks } from '/js/crm-tasks.js?v=20261122a';
import { initInvoices } from '/js/crm-invoices.js?v=20261103a';
import { initConvert } from '/js/crm-convert.js?v=20261115b';
import { initProperties } from '/js/crm-properties.js?v=20261124b';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' }[c]));
// קישור קובץ בתיק נשמר ע"י הלקוח — מציגים/שולחים אותו רק אם הוא באמת מצביע לאחסון שלנו
const safeUrl = (u) => /^https:\/\/firebasestorage\.googleapis\.com\//.test(String(u || '')) ? String(u) : '#';

if (!isConfigured) { $('login-view').hidden = true; $('setup-view').hidden = false; }
else boot();

async function boot() {
  const [{ initializeApp, deleteApp }, auth, fs, st, fnMod] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js'),
    import('https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js'),
    import('https://www.gstatic.com/firebasejs/10.12.0/firebase-storage.js'),
    import('https://www.gstatic.com/firebasejs/10.12.0/firebase-functions.js').catch(() => null)
  ]);
  const app = initializeApp(firebaseConfig);
  const authInstance = auth.getAuth(app);
  const db = fs.getFirestore(app);
  const storage = st.getStorage(app);
  // Cloud Functions (europe-west1) — כרגע: סנכרון חשבוניות מ-DOKKA. callFn(name, data) → תוצאה
  const fnApp = fnMod ? fnMod.getFunctions(app, 'europe-west1') : null;
  const callFn = (name, data) => { if (!fnApp) return Promise.reject(new Error('Functions SDK לא נטען')); return fnMod.httpsCallable(fnApp, name)(data || {}).then((r) => r.data); };
  let currentEmail = '', currentUid = '';

  const STATUS = {
    new:        { he: 'חדש',      cls: 'new' },
    contacted:  { he: 'יצרתי קשר', cls: 'contacted' },
    in_progress:{ he: 'בטיפול',   cls: 'contacted' },
    closed:     { he: 'נסגר',     cls: 'closed' }
  };
  const STATUS_KEYS = ['new', 'contacted', 'in_progress', 'closed'];

  /* ---------- עזרי תאריך ---------- */
  // סובלני לערכים פגומים: ליד נוצר ע"י כל גולש, ושדה תאריך משובש לא אמור להפיל את המסך
  function toDateObj(ts) { if (!ts) return null; if (typeof ts.toDate === 'function') { try { return ts.toDate(); } catch (e) { return null; } } if (typeof ts !== 'string' && typeof ts !== 'number') return null; const d = new Date(ts); return isNaN(d.getTime()) ? null : d; }
  function nowISO() { return new Date().toISOString(); }
  const p2 = (n) => ('0' + n).slice(-2);
  function fmtDate(ts) { const d = toDateObj(ts); if (!d) return '—'; return `${p2(d.getDate())}/${p2(d.getMonth()+1)}/${d.getFullYear()} ${p2(d.getHours())}:${p2(d.getMinutes())}`; }
  function fmtDay(ts) { const d = toDateObj(ts); if (!d) return ''; return `${d.getFullYear()}-${p2(d.getMonth()+1)}-${p2(d.getDate())}`; }
  function todayStr() { const d = new Date(); return `${d.getFullYear()}-${p2(d.getMonth()+1)}-${p2(d.getDate())}`; }
  function phoneIntl(p) { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('0')) d = '972' + d.slice(1); return d; }

  /* ---------- התחברות ---------- */
  $('login-form').addEventListener('submit', async (e) => {
    e.preventDefault(); $('login-error').textContent = '';
    try { await auth.signInWithEmailAndPassword(authInstance, $('email').value.trim(), $('password').value); }
    catch (err) {
      $('login-error').textContent = ['auth/invalid-credential','auth/wrong-password','auth/user-not-found'].includes(err.code)
        ? 'אימייל או סיסמה שגויים.' : err.code === 'auth/too-many-requests' ? 'יותר מדי ניסיונות. נסו מאוחר יותר.' : 'שגיאת התחברות.';
    }
  });
  $('logout-btn').addEventListener('click', () => auth.signOut(authInstance));

  // ניהול מנויי onSnapshot — כדי לנתק בהתנתקות ולא לצבור כפילויות בהתחברות חוזרת
  let unsubs = [];
  const track = (unsub) => { if (typeof unsub === 'function') unsubs.push(unsub); return unsub; };
  const detachAll = () => { unsubs.forEach((u) => { try { u(); } catch (e) {} }); unsubs = []; };

  auth.onAuthStateChanged(authInstance, (user) => {
    if (user) {
      detachAll();
      currentEmail = user.email; currentUid = user.uid;
      $('login-view').hidden = true; $('app-view').hidden = false; $('user-email').textContent = user.email;
      // רישום המשתמש לרשימת בעלי הגישה (לצורך הקצאה/סינון)
      fs.setDoc(fs.doc(db, 'crm_users', user.uid), { email: user.email, lastSeen: nowISO() }, { merge: true }).catch(() => {});
      if (!tasks) tasks = initTasks(taskCtx);
      if (!invoices) invoices = initInvoices(invCtx);
      if (!properties) properties = initProperties(propCtx);
      listenUsers();
      listenLeads(); listenCases(); listenDeals(); listenTestimonials(); teamCol.listen(); faqCol.listen(); articlesCol.listen();
    } else { detachAll(); if (tasks) tasks.detach(); if (invoices) invoices.detach(); if (properties) properties.detach(); $('app-view').hidden = true; $('login-view').hidden = false; }
  });

  /* ---------- תפריט נפתח בנייד (המבורגר) ---------- */
  function setNav(open) {
    document.body.classList.toggle('nav-open', open);
    $('nav-toggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('nav-backdrop').hidden = !open;
  }
  $('nav-toggle').addEventListener('click', () => setNav(!document.body.classList.contains('nav-open')));
  $('nav-backdrop').addEventListener('click', () => setNav(false));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setNav(false); });
  $('logout-btn-m').addEventListener('click', () => { setNav(false); $('logout-btn').click(); });

  /* ---------- טאבים ---------- */
  document.querySelectorAll('.crm-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.crm-tab').forEach((t) => t.classList.toggle('active', t === tab));
      setNav(false);
      ['leads', 'tasks', 'cases', 'convert', 'invoices', 'properties', 'deals', 'testimonials', 'team', 'faq', 'articles', 'users'].forEach((k) => { $('panel-' + k).hidden = (k !== tab.dataset.tab); });
      if (tab.dataset.tab === 'tasks' && tasks) tasks.refresh();
      if (tab.dataset.tab === 'invoices' && invoices) invoices.refresh();
      if (tab.dataset.tab === 'properties' && properties) properties.refresh();
    });
  });

  /* ============================================================
     לידים
     ============================================================ */
  let allLeads = [], leadFilter = 'all', searchQ = '', userFilter = '', quickFilter = '', sourceFilter = '', periodFilter = '';
  let teamUsers = [], allUsers = [], currentRole = 'agent';
  // הרשאות תיקים: סגירה/פתיחה מחדש — owner/manager · מחיקה — owner בלבד
  let canManageCases = false, canDeleteCase = false;
  const ROLES = { owner: 'בעלים', manager: 'מנהל', agent: 'נציג' };
  const normRole = (r) => (r === 'owner' || r === 'manager' || r === 'agent') ? r : 'agent';
  // שם תצוגה של מטפל לפי המייל — מהשם שהוגדר, אחרת החלק שלפני ה-@
  const displayName = (email) => { if (!email) return ''; email = String(email); const u = allUsers.find((x) => x.email === email); return (u && u.name) ? u.name : email.split('@')[0]; };

  /* ---------- משימות (js/crm-tasks.js) ---------- */
  let tasks = null;
  const taskCtx = {
    fs, db, $, esc, track, nowISO, fmtDate, todayStr, toDateObj, displayName, serviceLabel, phoneIntl,
    users: () => allUsers, role: () => currentRole, me: () => ({ email: currentEmail, uid: currentUid }),
    leads: () => allLeads, cases: () => allCases, currentLead: () => currentLead, currentCase: () => currentCase,
    openCase: (id) => { const c = allCases.find((x) => x.id === id); if (c) openCaseModal(c); },
  };

  /* ---------- המרת מסמכים (js/crm-convert.js) — תמונות → PDF, בדפדפן בלבד ---------- */
  initConvert({
    $, esc, loadJSZip, serviceLabel,
    cases: () => allCases, isClosed: (c) => isClosed(c),
    attachToCase: (caseId, itemKey, files) => attachToCase(caseId, itemKey, files),
  });

  /* ---------- חשבוניות (js/crm-invoices.js) — בעלים בלבד ---------- */
  let invoices = null;
  const invCtx = {
    fs, db, st, storage, $, esc, track, nowISO, fmtDate, todayStr, toDateObj, displayName, safeSeg, loadJSZip,
    me: () => ({ email: currentEmail, uid: currentUid }), role: () => currentRole, callFn,
  };

  /* ---------- נכסים (js/crm-properties.js) — סורק הנדל"ן, בעלים בלבד ---------- */
  let properties = null;
  const propCtx = {
    fs, db, $, esc, nowISO,
    me: () => ({ email: currentEmail, uid: currentUid }),
    openTask: (prefill) => { if (tasks) tasks.openNew(prefill); },
  };

  /* רשימת בעלי גישה — לבחירת מטפל, סינון וניהול משתמשים + הרשאות */
  function listenUsers() {
    track(fs.onSnapshot(fs.collection(db, 'crm_users'), (snap) => {
      allUsers = snap.docs.map((d) => ({ ...d.data(), uid: d.id }));
      teamUsers = allUsers.map((u) => u.email).filter(Boolean).sort();
      const me = allUsers.find((u) => u.uid === currentUid);
      currentRole = normRole(me && me.role);
      const ownerExists = allUsers.some((u) => u.role === 'owner');
      const isOwner = currentRole === 'owner';
      const canContent = isOwner || currentRole === 'manager' || !ownerExists;
      canManageCases = canContent;
      canDeleteCase = isOwner || !ownerExists;
      if (currentCase) renderClosedState(currentCase);   // רענון הכפתורים אם כרטיס פתוח
      // חשיפת טאבים לפי תפקיד: נציג=לידים בלבד · מנהל=+תוכן · בעלים=+משתמשים
      ['deals', 'testimonials', 'team', 'faq', 'articles'].forEach((k) => {
        const btn = document.querySelector('.crm-tab[data-tab="' + k + '"]'); if (btn) btn.hidden = !canContent;
      });
      $('tab-users').hidden = !(isOwner || !ownerExists);
      $('nav-title-content').hidden = !canContent;
      $('nav-title-admin').hidden = $('tab-users').hidden;
      // חשבוניות: בעלים בלבד (גם בחוקי Firestore/Storage) — לא נפתח ל-"אין בעלים עדיין"
      if (invoices) invoices.setOwner(isOwner);
      if (properties) properties.setOwner(isOwner);
      // אם הטאב הפעיל הוסתר — חוזרים ללידים
      const active = document.querySelector('.crm-tab.active');
      if (active && active.hidden) document.querySelector('.crm-tab[data-tab="leads"]').click();
      $('user-email').textContent = displayName(currentEmail);
      populateUserFilter();
      renderUsers(ownerExists, isOwner);
      renderLeads();   // רענון שמות המטפלים בטבלה כשרשימת המשתמשים נטענת/משתנה
      if (tasks) tasks.onUsersChanged();
    }, (err) => console.warn('users listener', err)));
  }
  function renderUsers(ownerExists, isOwner) {
    $('owner-claim').hidden = ownerExists;
    const body = $('users-body');
    if (!allUsers.length) { body.innerHTML = '<tr><td colspan="6" class="empty-state">אין משתמשים.</td></tr>'; return; }
    body.innerHTML = allUsers.map((u) => {
      const role = normRole(u.role); const isSelf = u.uid === currentUid;
      const roleCell = (isOwner && !isSelf)
        ? `<select class="status-select" data-role-uid="${u.uid}">${Object.keys(ROLES).map((k) => `<option value="${k}"${role === k ? ' selected' : ''}>${ROLES[k]}</option>`).join('')}</select>`
        : (role === 'owner' ? `<span class="src-badge src-manual">${ROLES[role]}</span>` : ROLES[role]);
      const nameCell = isOwner
        ? `<input class="name-edit" data-name-uid="${u.uid}" value="${esc(u.name || '')}" placeholder="${esc((u.email || '').split('@')[0])}">`
        : esc(u.name || (u.email || '').split('@')[0]);
      // טלפון: בעלים עורך לכולם, וכל משתמש עורך את שלו (משמש לתזכורות וואטסאפ במשימות)
      const phoneCell = (isOwner || isSelf)
        ? `<input class="name-edit" data-phone-uid="${u.uid}" value="${esc(u.phone || '')}" placeholder="050-0000000" inputmode="tel" style="direction:ltr;text-align:right">`
        : (u.phone ? `<span style="direction:ltr">${esc(u.phone)}</span>` : '—');
      return `<tr class="user-row"><td class="lead-name-cell" data-label="שם">${nameCell}</td>`+
        `<td class="lead-contact" data-label="אימייל" style="direction:ltr;text-align:right">${esc(u.email || '')}</td>`+
        `<td data-label="טלפון">${phoneCell}</td>`+
        `<td data-label="תפקיד">${roleCell}</td>`+
        `<td class="lead-date" data-label="כניסה אחרונה">${u.lastSeen ? fmtDate(u.lastSeen) : '—'}</td>`+
        `<td class="actions-cell"><div class="row-actions">`+
          `${isOwner ? `<button class="icon-btn" data-reset="${esc(u.email || '')}" title="איפוס סיסמה (שליחת מייל)"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></button>` : ''}`+
          `${(isOwner && !isSelf) ? `<button class="icon-btn danger" data-del-user="${u.uid}" title="הסרה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>` : ''}`+
        `</div></td></tr>`;
    }).join('');
    body.querySelectorAll('[data-reset]').forEach((b) => b.addEventListener('click', async () => {
      const email = b.dataset.reset; if (!email) return;
      if (!confirm('לשלוח מייל לאיפוס סיסמה אל:\n' + email + ' ?')) return;
      try { await auth.sendPasswordResetEmail(authInstance, email); alert('נשלח מייל איפוס סיסמה אל ' + email + '.\nהמשתמש יבחר סיסמה חדשה דרך הקישור במייל.'); }
      catch (err) { alert('שגיאה: ' + err.message); }
    }));
    body.querySelectorAll('[data-role-uid]').forEach((s) => s.addEventListener('change', () => fs.updateDoc(fs.doc(db, 'crm_users', s.dataset.roleUid), { role: s.value })));
    body.querySelectorAll('[data-name-uid]').forEach((inp) => inp.addEventListener('change', () => fs.updateDoc(fs.doc(db, 'crm_users', inp.dataset.nameUid), { name: inp.value.trim() })));
    body.querySelectorAll('[data-phone-uid]').forEach((inp) => inp.addEventListener('change', () => fs.updateDoc(fs.doc(db, 'crm_users', inp.dataset.phoneUid), { phone: inp.value.trim() }).catch((e) => alert('שגיאה בשמירת הטלפון: ' + e.message))));
    body.querySelectorAll('[data-del-user]').forEach((b) => b.addEventListener('click', () => {
      if (confirm('להסיר את המשתמש מהרשימה?\n(לחסימת התחברות מלאה — יש למחוק אותו גם ב-Firebase Console → Authentication)')) fs.deleteDoc(fs.doc(db, 'crm_users', b.dataset.delUser));
    }));
  }
  $('claim-owner').addEventListener('click', async () => {
    await fs.setDoc(fs.doc(db, 'crm_users', currentUid), { email: currentEmail, role: 'owner', lastSeen: nowISO() }, { merge: true });
  });
  $('add-user').addEventListener('click', () => {
    $('modal-title').textContent = 'משתמש חדש';
    $('modal-form').innerHTML =
      '<div class="field"><label>שם</label><input type="text" data-k="name"></div>'+
      '<div class="field"><label>אימייל</label><input type="email" data-k="email" autocomplete="off"></div>'+
      '<div class="field"><label>סיסמה (לפחות 6 תווים)</label><input type="text" data-k="password"></div>'+
      '<div class="field"><label>תפקיד</label><select data-k="role"><option value="agent">נציג — לידים בלבד</option><option value="manager">מנהל — לידים + תוכן</option><option value="owner">בעלים — הכל</option></select></div>';
    $('modal').hidden = false;
    $('modal-save').onclick = async () => {
      const g = (k) => { const el = $('modal-form').querySelector('[data-k="' + k + '"]'); return el ? el.value.trim() : ''; };
      const email = g('email'), password = g('password'), name = g('name'), role = g('role');
      if (!email || password.length < 6) { alert('נדרש אימייל תקין וסיסמה בת 6 תווים לפחות.'); return; }
      $('modal-save').disabled = true;
      try {
        const secApp = initializeApp(firebaseConfig, 'sec-' + new Date().getTime());
        const secAuth = auth.getAuth(secApp);
        const cred = await auth.createUserWithEmailAndPassword(secAuth, email, password);
        await fs.setDoc(fs.doc(db, 'crm_users', cred.user.uid), { email, name, role, lastSeen: nowISO() });
        await auth.signOut(secAuth);
        await deleteApp(secApp);
        closeModal();
        alert('המשתמש נוצר בהצלחה. הוא יכול להתחבר עם האימייל והסיסמה שהגדרת.');
      } catch (err) {
        alert('שגיאה: ' + (err.code === 'auth/email-already-in-use' ? 'האימייל כבר רשום.' : err.code === 'auth/weak-password' ? 'הסיסמה חלשה מדי.' : err.message));
      }
      $('modal-save').disabled = false;
    };
  });
  function userOptions(selected) {
    const extra = (selected && !teamUsers.includes(selected)) ? `<option value="${esc(selected)}">${esc(selected)}</option>` : '';
    return '<option value="">— לא הוקצה —</option>' + teamUsers.map((e) => `<option value="${esc(e)}"${e === selected ? ' selected' : ''}>${esc(displayName(e))}</option>`).join('') + extra;
  }
  function populateUserFilter() {
    const fu = $('filter-user'); if (!fu) return; const cur = fu.value;
    fu.innerHTML = '<option value="">כל המטפלים</option>' + teamUsers.map((e) => `<option value="${esc(e)}">${esc(displayName(e))}</option>`).join('');
    fu.value = cur;
  }
  $('filter-user').addEventListener('change', (e) => { userFilter = e.target.value; syncFilterTags(); renderLeads(); });

  function listenLeads() {
    track(fs.onSnapshot(fs.collection(db, 'leads'), (snap) => {
      allLeads = snap.docs.map((d) => ({ ...d.data(), id: d.id }))
        .sort((a, b) => (toDateObj(b.createdAt)?.getTime() || 0) - (toDateObj(a.createdAt)?.getTime() || 0));
      renderLeadStats(); renderLeads();
      if (tasks) tasks.refresh();
    }, (err) => { console.warn(err); $('leads-body').innerHTML = '<tr><td colspan="8" class="empty-state">שגיאה בטעינה. בדקו כללי אבטחה.</td></tr>'; }));
  }

  function isFollowUpDue(l) { return l.followUpAt && l.followUpAt <= todayStr() && l.status !== 'closed'; }

  const WAIT_MS = 48 * 3600 * 1000;   // ליד חדש שלא טופל מעל 48 שעות
  function isNewLead(l) { return (l.status || 'new') === 'new'; }
  function waitDays(l) { const d = toDateObj(l.createdAt); return d ? Math.floor((Date.now() - d.getTime()) / 86400000) : 0; }
  function isWaiting(l) { const d = toDateObj(l.createdAt); return isNewLead(l) && d && (Date.now() - d.getTime()) > WAIT_MS; }
  function isMineOpen(l) { return (l.assignedTo || '') === currentEmail && l.status !== 'closed'; }

  function renderLeadStats() {
    const now = new Date(); const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const nNew = allLeads.filter(isNewLead).length;
    const waiting = allLeads.filter(isWaiting);
    $('stat-total').textContent = allLeads.length;
    $('stat-new').textContent = nNew;
    $('stat-month').textContent = allLeads.filter((l) => { const d = toDateObj(l.createdAt); return d && d >= monthStart; }).length;
    $('stat-followup').textContent = allLeads.filter(isFollowUpDue).length;
    $('stat-wait').textContent = waiting.length;
    $('stat-oldest').textContent = waiting.length ? ('הוותיק ביותר: ' + Math.max(...waiting.map(waitDays)) + ' ימים') : 'אין ממתינים';
    $('stat-mine').textContent = allLeads.filter(isMineOpen).length;
    const lb = $('leads-badge'); lb.textContent = nNew; lb.hidden = !nNew;
    $('cnt-all').textContent = allLeads.length;
    $('cnt-new').textContent = nNew;
    $('cnt-contacted').textContent = allLeads.filter((l) => l.status === 'contacted' || l.status === 'in_progress').length;
    $('cnt-closed').textContent = allLeads.filter((l) => l.status === 'closed').length;
  }

  /* חיפוש + סינון */
  $('lead-search').addEventListener('input', (e) => { searchQ = e.target.value.trim().toLowerCase(); renderLeads(); });
  $('filters').addEventListener('click', (e) => {
    const b = e.target.closest('.filter-btn'); if (!b) return;
    leadFilter = b.dataset.filter;
    document.querySelectorAll('#filters .filter-btn').forEach((x) => x.classList.toggle('active', x === b));
    renderLeads();
  });
  // כרטיסי "דורש טיפול עכשיו" — סינון מהיר; לחיצה חוזרת מבטלת
  $('attn').addEventListener('click', (e) => {
    const b = e.target.closest('.attn-item'); if (!b) return;
    quickFilter = quickFilter === b.dataset.quick ? '' : b.dataset.quick;
    document.querySelectorAll('#attn .attn-item').forEach((x) => x.setAttribute('aria-pressed', x.dataset.quick === quickFilter ? 'true' : 'false'));
    renderLeads();
  });
  // כפתור "סינון" — מקור / מטפל / תקופה בחלונית אחת
  const SOURCE_HE = { website: 'אתר', facebook: 'פייסבוק', whatsapp: 'וואטסאפ', manual: 'ידני' };
  const PERIOD_HE = { today: 'היום', week: '7 הימים האחרונים', month: 'החודש' };
  function toggleFilterPop(open) { $('filter-pop').hidden = !open; $('filter-toggle').setAttribute('aria-expanded', open ? 'true' : 'false'); }
  $('filter-toggle').addEventListener('click', () => toggleFilterPop($('filter-pop').hidden));
  $('filter-close').addEventListener('click', () => { toggleFilterPop(false); $('filter-toggle').focus(); });
  document.addEventListener('click', (e) => { if (!$('filter-pop').hidden && !e.target.closest('.fwrap')) toggleFilterPop(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('filter-pop').hidden) { toggleFilterPop(false); $('filter-toggle').focus(); } });
  function syncFilterTags() {
    const items = [];
    if (sourceFilter) items.push(['filter-source', 'מקור: ' + (SOURCE_HE[sourceFilter] || sourceFilter)]);
    if (userFilter) items.push(['filter-user', 'מטפל: ' + displayName(userFilter)]);
    if (periodFilter) items.push(['filter-period', 'תקופה: ' + PERIOD_HE[periodFilter]]);
    const box = $('filter-tags');
    box.hidden = !items.length;
    box.innerHTML = items.map((i) => `<span class="ftag">${esc(i[1])}<button type="button" data-clear="${i[0]}" aria-label="הסרת הסינון ${esc(i[1])}">✕</button></span>`).join('');
    const c = $('filter-count'); c.hidden = !items.length; c.textContent = items.length;
  }
  function readFilters() { sourceFilter = $('filter-source').value; userFilter = $('filter-user').value; periodFilter = $('filter-period').value; syncFilterTags(); renderLeads(); }
  $('filter-source').addEventListener('change', readFilters);
  $('filter-period').addEventListener('change', readFilters);
  $('filter-clear').addEventListener('click', () => { ['filter-source', 'filter-user', 'filter-period'].forEach((id) => { $(id).value = ''; }); readFilters(); });
  $('filter-tags').addEventListener('click', (e) => { const b = e.target.closest('[data-clear]'); if (!b) return; $(b.dataset.clear).value = ''; readFilters(); });
  function periodStart() {
    const d = new Date(); d.setHours(0, 0, 0, 0);
    if (periodFilter === 'week') d.setDate(d.getDate() - 6);
    else if (periodFilter === 'month') d.setDate(1);
    return d;
  }

  function filteredLeads() {
    let rows = allLeads;
    const f = leadFilter;
    if (['new','contacted','closed'].includes(f)) rows = rows.filter((l) => (l.status||'new')===f || (f==='contacted'&&l.status==='in_progress'));
    if (quickFilter === 'new') rows = rows.filter(isNewLead);
    else if (quickFilter === 'wait') rows = rows.filter(isWaiting);
    else if (quickFilter === 'followup') rows = rows.filter(isFollowUpDue);
    else if (quickFilter === 'mine') rows = rows.filter(isMineOpen);
    if (sourceFilter) rows = rows.filter((l) => (l.source||'website') === sourceFilter);
    if (searchQ) rows = rows.filter((l) => [l.name,l.phone,l.email,l.message,l.topic,l.audience].filter(Boolean).join(' ').toLowerCase().includes(searchQ));
    if (periodFilter) { const from = periodStart(); rows = rows.filter((l) => { const d = toDateObj(l.createdAt); return d && d >= from; }); }
    if (userFilter) rows = rows.filter((l) => (l.assignedTo || '') === userFilter);
    return rows;
  }
  function srcBadge(source) {
    if (source === 'facebook') return '<span class="src-badge src-facebook">פייסבוק</span>';
    if (source === 'whatsapp') return '<span class="src-badge src-whatsapp">וואטסאפ</span>';
    if (source === 'manual') return '<span class="src-badge src-manual">ידני</span>';
    return '<span class="src-badge src-website">אתר</span>';
  }

  function renderLeads() {
    const rows = filteredLeads();
    const body = $('leads-body');
    if (!rows.length) { body.innerHTML = '<tr><td colspan="8" class="empty-state">אין פניות שמתאימות לסינון הזה.</td></tr>'; return; }
    body.innerHTML = rows.map((l) => {
      const st = STATUS[l.status||'new'] || STATUS.new;
      const src = srcBadge(l.source || 'website');
      const opts = STATUS_KEYS.filter((k)=>k!=='in_progress').map((k)=>`<option value="${k}"${(l.status||'new')===k?' selected':''}>${STATUS[k].he}</option>`).join('');
      const topic = [l.audience, l.topic].filter(Boolean).join(' · ') || '—';
      const assigned = l.assignedTo ? esc(displayName(l.assignedTo)) : '<span style="color:var(--color-warm-gray)">—</span>';
      const late = isWaiting(l) ? ` <span class="lead-wait">ממתין ${waitDays(l)} ימים</span>` : '';
      const fu = isFollowUpDue(l) ? ' <span class="fu-clock" title="ממתין לפולו-אפ"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7.5V12l3 2"/></svg></span>' : '';
      return `<tr data-lead="${esc(l.id)}" class="lead-row ls-${st.cls}">`+
        `<td class="lead-date" data-label="תאריך">${fmtDate(l.createdAt)}</td>`+
        `<td class="lead-name-cell" data-label="שם"><div class="lead-name"><span class="lead-dot"></span>${esc(l.name)}${fu}${late}</div>${l.message?`<div class="lead-sub">${esc(l.message)}</div>`:''}</td>`+
        `<td class="lead-contact" data-label="יצירת קשר"><a href="tel:${esc(l.phone)}" onclick="event.stopPropagation()">${esc(l.phone)}</a>${l.email?`<a href="mailto:${esc(l.email)}" onclick="event.stopPropagation()">${esc(l.email)}</a>`:''}</td>`+
        `<td data-label="קהל / נושא">${esc(topic)}</td><td data-label="מקור">${src}</td><td data-label="מטופל ע״י">${assigned}</td>`+
        `<td data-label="סטטוס"><select class="status-select ${st.cls}" data-id="${esc(l.id)}" onclick="event.stopPropagation()">${opts}</select></td>`+
        `<td class="actions-cell"><div class="row-actions"><span class="open-hint">פרטים ›</span>`+
        `<button type="button" class="icon-btn case-btn${caseForLead(l.id)?' has-case':''}" data-newcase="${esc(l.id)}" title="${caseForLead(l.id)?'תיק לקוח קיים — פתיחה':'פתיחת תיק לקוח'}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>${caseForLead(l.id)?'<path d="m9 13 2 2 4-4"/>':'<path d="M12 10v6M9 13h6"/>'}</svg></button>`+
        `<a class="icon-btn" href="https://wa.me/${phoneIntl(l.phone)}" target="_blank" rel="noopener" title="וואטסאפ" onclick="event.stopPropagation()"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15l-1.3 4.7 4.8-1.3A10 10 0 1 0 12 2z"/></svg></a></div></td></tr>`;
    }).join('');
    body.querySelectorAll('[data-newcase]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      openCaseForLead(allLeads.find((x) => x.id === b.dataset.newcase));
    }));
    body.querySelectorAll('.status-select').forEach((s) => s.addEventListener('change', () => changeStatus(s.dataset.id, s.value)));
    body.querySelectorAll('.lead-row').forEach((r) => r.addEventListener('click', () => openLeadModal(allLeads.find((x) => x.id === r.dataset.lead))));
  }

  /* עדכון סטטוס עם רישום פעילות */
  async function changeStatus(id, status) {
    const lead = allLeads.find((x) => x.id === id); if (!lead) return;
    const updates = { status };
    const act = (lead.activity || []).slice();
    act.push({ at: nowISO(), by: currentEmail, action: 'שינה סטטוס ל: ' + (STATUS[status]?.he || status) });
    if (status === 'closed') { updates.closedBy = currentEmail; updates.closedAt = nowISO(); }
    updates.activity = act;
    await fs.updateDoc(fs.doc(db, 'leads', id), updates);
  }

  /* ---------- ליד → תיק לקוח ---------- */
  // מחזיר תיק קיים שנפתח מהליד הזה (מניעת כפילות), אם יש
  function caseForLead(leadId) {
    return allCases.find((c) => c.fromLead === leadId) || null;
  }
  function openCaseForLead(lead) {
    if (!lead) return;
    $('lead-modal').hidden = true;
    const tabBtn = document.querySelector('.crm-tab[data-tab="cases"]');
    if (tabBtn) tabBtn.click();
    const existing = caseForLead(lead.id);
    if (existing) { openCaseModal(existing); return; }   // כבר קיים תיק — פותחים אותו
    openNewCaseForm({ leadId: lead.id, name: lead.name || '', phone: lead.phone || '', email: lead.email || '', topic: lead.topic || '', audience: lead.audience || '' });
  }

  /* ---------- כרטיס ליד ---------- */
  let currentLead = null;
  function openLeadModal(lead) {
    if (!lead) return; currentLead = lead;
    $('lc-name').textContent = lead.name || '—';
    const srcTxt = lead.source === 'facebook' ? 'פייסבוק' : lead.source === 'whatsapp' ? 'וואטסאפ' : lead.source === 'manual' ? 'ידני' : 'אתר';
    $('lc-sub').innerHTML = [fmtDate(lead.createdAt), srcTxt, [lead.audience,lead.topic].filter(Boolean).join(' · ')].filter(Boolean).map(esc).join(' · ');
    $('lc-quick').innerHTML =
      `<a class="crm-btn" style="width:auto" href="https://wa.me/${phoneIntl(lead.phone)}" target="_blank" rel="noopener">וואטסאפ</a>`+
      `<a class="btn-ghost" href="tel:${esc(lead.phone)}">${esc(lead.phone)}</a>`+
      (lead.email?`<a class="btn-ghost" href="mailto:${esc(lead.email)}">${esc(lead.email)}</a>`:'')+
      `<button type="button" class="btn-ghost lc-to-case" id="lc-open-case">${caseForLead(lead.id) ? 'מעבר לתיק הלקוח ›' : 'פתיחת תיק לקוח ›'}</button>`;
    $('lc-open-case').onclick = () => openCaseForLead(lead);
    $('lc-status').innerHTML = STATUS_KEYS.filter((k)=>k!=='in_progress').map((k)=>`<option value="${k}"${(lead.status||'new')===k?' selected':''}>${STATUS[k].he}</option>`).join('');
    $('lc-status').className = 'status-select ' + (STATUS[lead.status||'new']?.cls||'new');
    $('lc-assigned').innerHTML = userOptions(lead.assignedTo || '');
    $('lc-assigned').value = lead.assignedTo || '';
    $('lc-followup').value = lead.followUpAt || '';
    $('lc-notes').value = lead.notes || '';
    renderActivity(lead.activity || []);
    $('lead-modal').hidden = false;
    if (tasks) tasks.refresh();
  }
  function renderActivity(act) {
    const list = $('lc-activity-list');
    if (!act.length) { list.innerHTML = '<li class="lc-empty">אין פעילות עדיין.</li>'; return; }
    list.innerHTML = act.slice().reverse().map((a) =>
      `<li><span class="act-when">${fmtDate(a.at)}</span> <b>${esc(displayName(a.by))}</b> — ${esc(a.action)}</li>`).join('');
  }
  $('lc-assign-me').addEventListener('click', () => { $('lc-assigned').value = currentEmail; });
  $('lc-close').addEventListener('click', () => $('lead-modal').hidden = true);
  $('lc-cancel').addEventListener('click', () => $('lead-modal').hidden = true);
  $('lead-modal').addEventListener('click', (e) => { if (e.target === $('lead-modal')) $('lead-modal').hidden = true; });
  $('lc-delete').addEventListener('click', async () => {
    if (currentLead && confirm('למחוק את הפנייה לצמיתות?')) { await fs.deleteDoc(fs.doc(db, 'leads', currentLead.id)); $('lead-modal').hidden = true; }
  });
  $('lc-save').addEventListener('click', async () => {
    if (!currentLead) return;
    const l = currentLead;
    const newStatus = $('lc-status').value, newAssigned = $('lc-assigned').value.trim(), newFollow = $('lc-followup').value, newNotes = $('lc-notes').value;
    const act = (l.activity || []).slice();
    const updates = { status: newStatus, assignedTo: newAssigned, followUpAt: newFollow, notes: newNotes };
    if (newStatus !== (l.status || 'new')) {
      act.push({ at: nowISO(), by: currentEmail, action: 'שינה סטטוס ל: ' + (STATUS[newStatus]?.he || newStatus) });
      if (newStatus === 'closed') { updates.closedBy = currentEmail; updates.closedAt = nowISO(); }
    }
    if (newAssigned !== (l.assignedTo || '')) act.push({ at: nowISO(), by: currentEmail, action: newAssigned ? ('הקצה ל: ' + displayName(newAssigned)) : 'ביטל הקצאה' });
    if (newNotes !== (l.notes || '')) act.push({ at: nowISO(), by: currentEmail, action: 'עדכן הערות' });
    if (newFollow !== (l.followUpAt || '')) act.push({ at: nowISO(), by: currentEmail, action: newFollow ? ('קבע פולו-אפ ל: ' + newFollow) : 'הסיר פולו-אפ' });
    updates.activity = act;
    $('lc-save').disabled = true;
    try { await fs.updateDoc(fs.doc(db, 'leads', l.id), updates); $('lead-modal').hidden = true; }
    catch (err) { alert('שגיאה בשמירה: ' + err.message); }
    $('lc-save').disabled = false;
  });

  /* ---------- ייצוא Excel (CSV) ---------- */
  $('export-csv').addEventListener('click', () => {
    const rows = filteredLeads();
    const head = ['תאריך','שם','טלפון','אימייל','קהל','נושא','מקור','סטטוס','מטופל ע"י','פולו-אפ','הערות'];
    const csvRows = [head];
    rows.forEach((l) => csvRows.push([
      fmtDate(l.createdAt), l.name||'', l.phone||'', l.email||'', l.audience||'', l.topic||'',
      l.source==='facebook'?'פייסבוק':l.source==='whatsapp'?'וואטסאפ':l.source==='manual'?'ידני':'אתר', STATUS[l.status||'new']?.he||'', l.assignedTo||'', l.followUpAt||'', (l.notes||'').replace(/\n/g,' ')
    ]));
    // מונע הזרקת נוסחאות ל-Excel: תא שמתחיל ב- = + - @ מקבל גרש מגן
    const safe = (c) => { let s = String(c == null ? '' : c); if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; return s.replace(/"/g, '""'); };
    const csv = '﻿' + csvRows.map((r) => r.map((c) => '"' + safe(c) + '"').join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'leads-' + todayStr() + '.csv'; a.click();
    URL.revokeObjectURL(url);
  });

  /* ---------- הוספת לקוח ידנית ---------- */
  $('add-lead').addEventListener('click', () => {
    $('modal-title').textContent = 'לקוח חדש';
    const AUDIENCE = ['משקיע פרטי', 'יזם נדל"ן', 'משפחה / יחיד', 'בעל עסק / חברה', 'זקוק למבנה מימון', 'אחר'];
    const TOPIC = ['מימון ומשכנתאות', 'הבראה פיננסית', 'ניהול חוב', 'ייעוץ עסקי ואסטרטגיה', 'הסדרי חוב', 'חדלות פירעון', 'נדל"ן בישראל', 'נדל"ן בחו"ל', 'התחדשות עירונית', 'אחר'];
    const F = [
      { k: 'name', l: 'שם מלא', t: 'text' }, { k: 'phone', l: 'טלפון', t: 'text' },
      { k: 'email', l: 'אימייל', t: 'text' },
      { k: 'audience', l: 'קהל יעד', t: 'select', opts: AUDIENCE },
      { k: 'topic', l: 'נושא / סיבת פנייה', t: 'select', opts: TOPIC },
      { k: 'message', l: 'הערה', t: 'textarea' },
    ];
    $('modal-form').innerHTML = F.map((f) => {
      let inp;
      if (f.t === 'textarea') inp = `<textarea data-k="${f.k}"></textarea>`;
      else if (f.t === 'select') inp = `<select data-k="${f.k}"><option value="">— בחרו —</option>${f.opts.map((o) => `<option value="${esc(o)}">${esc(o)}</option>`).join('')}</select>`;
      else inp = `<input type="text" data-k="${f.k}">`;
      return `<div class="field"><label>${f.l}</label>${inp}</div>`;
    }).join('');
    $('modal').hidden = false;
    $('modal-save').onclick = async () => {
      const d = {}; $('modal-form').querySelectorAll('[data-k]').forEach((el) => { d[el.dataset.k] = el.value.trim(); });
      if (!d.name || !d.phone) { alert('שם וטלפון הם שדות חובה.'); return; }
      $('modal-save').disabled = true;
      try {
        await fs.addDoc(fs.collection(db, 'leads'), {
          ...d, source: 'manual', status: 'new', notes: '', assignedTo: '', lang: 'he',
          activity: [{ by: currentEmail, at: nowISO(), action: 'נוצר ידנית' }],
          createdAt: fs.serverTimestamp(),
        });
        closeModal();
      } catch (err) { alert('שגיאה: ' + err.message); }
      $('modal-save').disabled = false;
    };
  });

  /* ============================================================
     תיקי לקוחות (פורטל מסמכים)
     ============================================================ */
  let allCases = [];
  const caseToE164 = (raw) => {
    let d = (raw || '').replace(/\D/g, '');
    if (d.indexOf('972') === 0) d = d.slice(3); else if (d.indexOf('0') === 0) d = d.slice(1);
    return /^\d{8,9}$/.test(d) ? '+972' + d : '';
  };
  let pendingOpenCase = null;
  const PORTAL_URL = location.origin + '/portal/';

  /* ---- הודעת קליטה ללקוח (וואטסאפ / מייל) ---- */
  function caseMissingItems(c) {
    return (c.items || []).filter((it) => (c.stage2Open ? it.stage === 2 : it.stage === 1) && it.status !== 'received');
  }
  // הודעה קצרה וכללית — רשימת המסמכים המלאה מחכה ללקוח בתוך האזור האישי
  function caseMessage(c) {
    const how = c.clientPhone && c.clientEmail
      ? 'בקוד חד-פעמי ב-SMS או בקישור למייל'
      : c.clientPhone ? 'בקוד חד-פעמי ב-SMS'
      : 'בקישור חד-פעמי למייל';
    const intro = c.stage2Open
      ? 'התהליך שלך בהורייזון פסגות גרופ מתקדם, ולשלב הבא נדרשים כמה מסמכים נוספים.'
      : 'פתחנו עבורך תיק אישי בהורייזון פסגות גרופ.';
    return 'שלום ' + (c.clientName || '') + ',\n\n' +
      intro + '\n' +
      'רשימת המסמכים הנדרשים וההעלאה שלהם, הכל באזור האישי שלך:\n' + PORTAL_URL + '\n\n' +
      'הכניסה ' + how + ', ללא סיסמה. בכניסה הראשונה מאשרים את הודעת הפרטיות ורשימת המסמכים נפתחת.\n\n' +
      'בברכה,\nהורייזון פסגות גרופ';
  }
  async function markSent(c, via) {
    const at = nowISO();
    c.lastSentAt = at; c.lastSentBy = currentEmail; c.lastSentVia = via;
    renderSentNote(c);
    try { await fs.updateDoc(fs.doc(db, 'cases', c.id), { lastSentAt: at, lastSentBy: currentEmail, lastSentVia: via }); }
    catch (e) { console.warn(e); }
  }
  function renderSentNote(c) {
    const n = $('cm-sent'); if (!n) return;
    const via = c.lastSentVia === 'email' ? 'במייל' : c.lastSentVia === 'whatsapp' ? 'בוואטסאפ' : '';
    n.textContent = (c.lastSentAt
      ? ('נשלח ' + via + ' ' + fmtDate(c.lastSentAt) + (c.lastSentBy ? ' · ' + displayName(c.lastSentBy) : ''))
      : 'טרם נשלח ללקוח') +
      (c.lastReminderAt ? ' · תזכורת ' + (c.reminderCount > 1 ? '(' + c.reminderCount + ') ' : '') + fmtDate(c.lastReminderAt) : '');
    n.className = 'cm-sent' + (c.lastSentAt ? ' ok' : '');
  }
  function renderSendBar(c) {
    const wa = $('cm-send-wa'), ml = $('cm-send-mail'), cp = $('cm-copy-msg');
    wa.disabled = !c.clientPhone; wa.title = c.clientPhone ? '' : 'אין טלפון בתיק';
    ml.disabled = !c.clientEmail; ml.title = c.clientEmail ? '' : 'אין אימייל בתיק';
    wa.onclick = () => {
      window.open('https://wa.me/' + phoneIntl(c.clientPhone) + '?text=' + encodeURIComponent(caseMessage(c)), '_blank', 'noopener');
      markSent(c, 'whatsapp');
    };
    ml.onclick = () => {
      const subj = c.stage2Open ? 'מסמכים משלימים — הורייזון פסגות גרופ' : 'פתיחת תיק — המסמכים הנדרשים | הורייזון פסגות גרופ';
      window.location.href = 'mailto:' + c.clientEmail + '?subject=' + encodeURIComponent(subj) + '&body=' + encodeURIComponent(caseMessage(c));
      markSent(c, 'email');
    };
    cp.onclick = async () => {
      try {
        await navigator.clipboard.writeText(caseMessage(c));
        cp.textContent = 'הועתק ✓'; setTimeout(() => { cp.textContent = 'העתקת ההודעה'; }, 1600);
      } catch (e) { window.prompt('העתיקו את ההודעה:', caseMessage(c)); }
    };
    renderSentNote(c);
    const rm = $('cm-remind');
    rm.disabled = isClosed(c) || !(c.clientPhone || c.clientEmail);
    rm.onclick = () => sendReminder(c);
    $('cm-zip').onclick = () => downloadAllFiles(c);
    const mg = $('cm-migrate');
    if (migrating) return;
    mg.hidden = !(canManageCases && legacyFileCount(c));
    mg.textContent = '🗂 סידור קבצים לפי שם לקוח (' + legacyFileCount(c) + ')';
    mg.onclick = async () => {
      if (!confirm('להעביר ' + legacyFileCount(c) + ' קבצים של התיק לתיקייה על שם הלקוח ב-Storage?\nהקישורים בתיק יתעדכנו אוטומטית.')) return;
      mg.disabled = true; migrating = true;
      const r = await migrateCaseFiles(c, (t) => { mg.textContent = t; });
      mg.disabled = false; migrating = false;
      alert('הועברו ' + r.moved + ' קבצים' + (r.failed ? ', ' + r.failed + ' נכשלו (ראו קונסול)' : '') + '.');
      renderCaseItems(c); renderSendBar(c); renderCases();
    };
  }
  /* ---- העברת קבצים ישנים (client-cases/{caseId}/…) למבנה לפי שם לקוח (clients/{שם}/…) ----
     רץ בדפדפן: הורדה (דורש CORS על ה-bucket) → העלאה לנתיב החדש → עדכון התיק → מחיקת הישן */
  let migrating = false;
  const isLegacyPath = (f) => !f.path || !f.path.startsWith('clients/');
  function legacyFileCount(c) { let n = 0; (c.items || []).forEach((it) => (it.files || []).forEach((f) => { if (isLegacyPath(f)) n++; })); return n; }
  async function migrateCaseFiles(c, progress) {
    const items = (c.items || []).map((it) => ({ ...it, files: (it.files || []).slice() }));
    const total = legacyFileCount(c);
    let moved = 0, failed = 0;
    for (const it of items) {
      for (let i = 0; i < it.files.length; i++) {
        const f = it.files[i];
        if (!isLegacyPath(f)) continue;
        if (progress) progress('מעביר ' + (moved + failed + 1) + '/' + total + '…');
        try {
          const r = await fetch(f.url);
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const blob = await r.blob();
          const path = storagePath(c, it, f.name);
          const sref = st.ref(storage, path);
          await st.uploadBytes(sref, blob, { contentType: blob.type || 'application/pdf' });
          const url = await st.getDownloadURL(sref);
          it.files[i] = { ...f, path, url, migratedFrom: f.path || '' };
          if (f.path) { try { await st.deleteObject(st.ref(storage, f.path)); } catch (e) { console.warn('old delete', e); } }
          moved++;
        } catch (e) { failed++; console.warn('migrate failed', f, e); }
      }
    }
    if (moved) {
      try { await fs.updateDoc(fs.doc(db, 'cases', c.id), { items }); c.items = items; }
      catch (e) { console.warn(e); alert('הקבצים הועברו אך עדכון התיק נכשל: ' + e.message); }
    }
    return { moved, failed };
  }
  async function migrateAllCases(btn) {
    const todo = allCases.filter((c) => legacyFileCount(c));
    const total = todo.reduce((n, c) => n + legacyFileCount(c), 0);
    if (!todo.length) return;
    if (!confirm('להעביר ' + total + ' קבצים ב-' + todo.length + ' תיקים לתיקיות על שם הלקוחות?\nהפעולה עשויה לקחת כמה דקות — אל תסגרו את הדף.')) return;
    btn.disabled = true; migrating = true;
    let moved = 0, failed = 0, k = 0;
    for (const c of todo) {
      k++;
      const r = await migrateCaseFiles(c, (t) => { btn.textContent = '🗂 תיק ' + k + '/' + todo.length + ' · ' + t; });
      moved += r.moved; failed += r.failed;
    }
    btn.disabled = false; migrating = false;
    alert('הסתיים: הועברו ' + moved + ' קבצים' + (failed ? ', ' + failed + ' נכשלו (ראו קונסול)' : '') + '.');
    renderCases();
  }
  /* ---- תזכורת ללקוח על מסמכים חסרים (וואטסאפ אם יש טלפון, אחרת מייל) ---- */
  function reminderMessage(c) {
    const missing = caseMissingItems(c);
    return 'שלום ' + (c.clientName || '') + ',\n' +
      'תזכורת קטנה מהורייזון פסגות גרופ 🙂\n' +
      'כדי שנוכל להתקדם בתיק שלך, עדיין חסרים לנו המסמכים הבאים:\n' +
      missing.map((it) => '\u2022 ' + it.label).join('\n') + '\n\n' +
      'להעלאה מהנייד, בקישור המאובטח:\n' + PORTAL_URL + '\n' +
      'הכניסה בקוד חד-פעמי (SMS או מייל) — ללא סיסמה.\n\n' +
      'נשמח לקבל אותם בהקדם. תודה!\nהורייזון פסגות גרופ';
  }
  async function sendReminder(c) {
    const missing = caseMissingItems(c);
    if (!missing.length) { alert('לא חסרים מסמכים בתיק — אין על מה להזכיר.'); return; }
    const msg = reminderMessage(c);
    let via;
    if (c.clientPhone && (!c.clientEmail || confirm('לשלוח את התזכורת בוואטסאפ?\n(ביטול = שליחה במייל)'))) {
      via = 'whatsapp';
      window.open('https://wa.me/' + phoneIntl(c.clientPhone) + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
    } else if (c.clientEmail) {
      via = 'email';
      window.location.href = 'mailto:' + c.clientEmail + '?subject=' + encodeURIComponent('תזכורת — מסמכים חסרים בתיק | הורייזון פסגות גרופ') + '&body=' + encodeURIComponent(msg);
    } else return;
    const at = nowISO();
    const upd = { lastReminderAt: at, lastReminderBy: currentEmail, lastReminderVia: via, reminderCount: fs.increment(1) };
    try { await fs.updateDoc(fs.doc(db, 'cases', c.id), upd); } catch (e) { console.warn(e); }
    Object.assign(c, { lastReminderAt: at, lastReminderBy: currentEmail, lastReminderVia: via, reminderCount: (c.reminderCount || 0) + 1 });
    renderSentNote(c);
  }
  /* ---- הורדת כל מסמכי התיק כ-ZIP (JSZip מ-CDN, נטען רק בלחיצה) ----
     דורש הגדרת CORS חד-פעמית על ה-bucket (ראו cors.json + README-STORAGE-CORS.md) */
  let jszipP = null;
  function loadJSZip() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    if (!jszipP) jszipP = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
      s.onload = () => res(window.JSZip); s.onerror = () => { jszipP = null; rej(new Error('טעינת ספריית ה-ZIP נכשלה')); };
      document.head.appendChild(s);
    });
    return jszipP;
  }
  async function downloadAllFiles(c) {
    const all = [];
    (c.items || []).forEach((it) => (it.files || []).forEach((f) => { if (f.url) all.push({ it, f }); }));
    if (!all.length) { alert('אין עדיין קבצים בתיק.'); return; }
    const btn = $('cm-zip'), orig = btn.textContent;
    btn.disabled = true;
    const say = (t) => { btn.textContent = t; };
    try {
      say('מכין ZIP…');
      const JSZip = await loadJSZip();
      const zip = new JSZip();
      const root = zip.folder(safeSeg(c.clientName) || 'תיק');
      const used = new Set();
      let n = 0;
      for (const { it, f } of all) {
        n++; say('מוריד ' + n + '/' + all.length + '…');
        const r = await fetch(f.url);
        if (!r.ok) throw new Error('HTTP ' + r.status + ' עבור ' + f.name);
        const blob = await r.blob();
        const folder = safeSeg(it.label) || 'מסמך';
        let name = safeSeg(f.name, 100) || 'file', k = folder + '/' + name, i = 2;
        while (used.has(k)) { const m = name.match(/^(.*?)(\.[^.]+)?$/); k = folder + '/' + m[1] + ' (' + i++ + ')' + (m[2] || ''); }
        used.add(k);
        root.file(k, blob, { date: f.at ? new Date(f.at) : new Date() });
      }
      say('אורז…');
      const out = await zip.generateAsync({ type: 'blob' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(out);
      a.download = (safeSeg(c.clientName) || 'תיק') + ' — מסמכים.zip';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    } catch (e) {
      console.warn('zip', e);
      const cors = e instanceof TypeError;   // fetch שנכשל בלי תשובה = חסימת CORS
      alert(cors
        ? 'ההורדה המרוכזת נחסמה על-ידי הדפדפן: ה-bucket עדיין לא מוגדר ל-CORS.\nזו הגדרה חד-פעמית (הוראות בקובץ README-STORAGE-CORS.md בפרויקט).\nבינתיים אפשר להוריד כל קובץ בנפרד בלחיצה עליו.'
        : 'ההורדה נכשלה: ' + (e.message || e));
    }
    btn.disabled = false; btn.textContent = orig;
  }

  function listenCases() {
    track(fs.onSnapshot(fs.collection(db, 'cases'), (snap) => {
      allCases = snap.docs.map((d) => ({ ...d.data(), id: d.id }))
        .sort((a, b) => (toDateObj(b.createdAt)?.getTime() || 0) - (toDateObj(a.createdAt)?.getTime() || 0));
      renderCases();
      if (allLeads.length) renderLeads();   // עדכון סימון "יש תיק" בשורות הלידים
      if (currentCase && !$('case-modal').hidden) {   // כרטיס פתוח — רענון חי כשהלקוח מעלה
        const fresh = allCases.find((x) => x.id === currentCase.id);
        if (fresh) { currentCase = fresh; renderCaseItems(fresh); renderSendBar(fresh); renderLawyerNote(fresh); }
      }
      if (tasks) tasks.refresh();           // הפעמון מציג גם אירועי מסמכים
    }, (err) => { console.warn(err); $('cases-grid').innerHTML = '<p class="empty-state">שגיאה בטעינה. בדקו כללי אבטחה.</p>'; }));
  }
  function casePct(c) {
    const items = (c.items || []).filter((it) => it.stage === 1 || c.stage2Open);
    if (!items.length) return 0;
    return Math.round(items.filter((it) => it.status === 'received').length / items.length * 100);
  }
  const isClosed = (c) => c.status === 'closed';
  let casesFilter = 'active';   // active | closed | all
  let casesTypeF = '', casesQ = '';   // סינון לפי תחום + חיפוש חופשי
  /* תצוגה + מיון — נשמרים בדפדפן (localStorage) */
  const CASE_SORTS = [
    ['newest', 'חדשים קודם'], ['oldest', 'ישנים קודם'], ['name', 'שם א-ב'],
    ['attention', 'דורשים טיפול קודם'], ['progress_low', 'התקדמות: נמוכה → גבוהה'], ['progress_high', 'התקדמות: גבוהה → נמוכה'],
    ['activity', 'פעילות אחרונה'],
  ];
  const CASE_VIEWS = [['cards', '▦ כרטיסים'], ['table', '☰ טבלה'], ['groups', '⊞ לפי תחום']];
  const pref = (k, def, allowed) => { try { const v = localStorage.getItem(k); return allowed.includes(v) ? v : def; } catch (e) { return def; } };
  let casesSort = pref('hp_cases_sort', 'newest', CASE_SORTS.map((x) => x[0]));
  let casesView = pref('hp_cases_view', 'cards', CASE_VIEWS.map((x) => x[0]));
  const savePref = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
  const T = (ts) => toDateObj(ts)?.getTime() || 0;
  // "דורש טיפול": הלקוח סיים > מסמכים ממתינים לבדיקה > טרם נשלח ללקוח > השאר
  function caseAttention(c) {
    if (isClosed(c)) return 0;
    if (c.clientDoneAt) return 4;
    if ((c.items || []).some((it) => it.status === 'pending' && (it.files || []).length)) return 3;
    if (!c.lastSentAt) return 2;
    return 1;
  }
  function caseActivity(c) {
    let t = Math.max(T(c.createdAt), T(c.lastSentAt), T(c.lastReminderAt), T(c.clientDoneAt), T(c.lawyerSentAt), T(c.closedAt));
    (c.items || []).forEach((it) => (it.files || []).forEach((f) => { t = Math.max(t, T(f.at)); }));
    return t;
  }
  function sortCases(rows) {
    const r = rows.slice();
    const byName = (a, b) => String(a.clientName || '').localeCompare(String(b.clientName || ''), 'he');
    switch (casesSort) {
      case 'oldest': return r.sort((a, b) => T(a.createdAt) - T(b.createdAt));
      case 'name': return r.sort(byName);
      case 'attention': return r.sort((a, b) => caseAttention(b) - caseAttention(a) || caseActivity(b) - caseActivity(a));
      case 'progress_low': return r.sort((a, b) => casePct(a) - casePct(b) || byName(a, b));
      case 'progress_high': return r.sort((a, b) => casePct(b) - casePct(a) || byName(a, b));
      case 'activity': return r.sort((a, b) => caseActivity(b) - caseActivity(a));
      default: return r.sort((a, b) => T(b.createdAt) - T(a.createdAt));
    }
  }
  function filteredCases() {
    let rows = allCases;
    if (casesFilter === 'closed') rows = rows.filter(isClosed);
    else if (casesFilter !== 'all') rows = rows.filter((c) => !isClosed(c));
    if (casesTypeF) rows = rows.filter((c) => c.serviceType === casesTypeF);
    if (casesQ) rows = rows.filter((c) => [c.clientName, c.clientPhone, c.clientEmail, serviceLabel(c.serviceType)].filter(Boolean).join(' ').toLowerCase().includes(casesQ));
    return sortCases(rows);
  }
  function caseCardHTML(c) {
    const p = casePct(c);
    const contact = esc(c.clientPhone || c.clientEmail || '');
    return '<div class="case-card' + (isClosed(c) ? ' closed' : '') + '" data-case="' + c.id + '">' +
      '<div class="case-card-head"><b>' + esc(c.clientName || '—') + '</b>' +
      (isClosed(c) ? '<span class="src-badge case-badge-closed">סגור</span>'
        : c.stage2Open ? '<span class="src-badge src-manual">שלב 2</span>' : '') + '</div>' +
      '<div class="case-card-svc">' + esc(serviceLabel(c.serviceType)) + '</div>' +
      '<div class="case-card-contact" style="direction:ltr;text-align:right">' + contact + '</div>' +
      '<div class="case-progress"><div class="case-progress-bar"><span style="width:' + p + '%"></span></div><em>' + p + '%</em></div>' +
      '<div class="case-card-sent' + (c.lastSentAt ? ' ok' : '') + '">' +
        (c.lastSentAt ? '✓ נשלח ללקוח ' + fmtDate(c.lastSentAt) : 'טרם נשלח ללקוח') + '</div>' +
        (c.clientDoneAt && !isClosed(c) ? '<div class="client-done-flag">📤 הלקוח סיים להעלות (' + fmtDate(c.clientDoneAt) + ') — ממתין לבדיקה</div>' : '') +
        (!c.consentAt && !isClosed(c) ? '<div class="case-card-consent">🔏 ממתין לאישור הודעת הפרטיות בפורטל</div>' : '') +
      '</div>';
  }
  function caseStatusText(c) {
    if (isClosed(c)) return '<span class="src-badge case-badge-closed">סגור</span>';
    if (!c.consentAt) return '<span class="case-st st-noconsent">ממתין להסכמה</span>';
    const a = caseAttention(c);
    return a === 4 ? '<span class="case-st st-done">📤 לבדיקה</span>'
      : a === 3 ? '<span class="case-st st-review">ממתין לבדיקה</span>'
      : a === 2 ? '<span class="case-st st-unsent">טרם נשלח</span>'
      : c.stage2Open ? '<span class="src-badge src-manual">שלב 2</span>' : '<span class="case-st st-ok">בתהליך</span>';
  }
  function caseTableHTML(list) {
    return '<div class="leads-table-wrap cases-table-wrap"><table class="leads cases-table"><thead><tr>' +
      '<th>לקוח</th><th>תחום</th><th>יצירת קשר</th><th>התקדמות</th><th>סטטוס</th><th>נשלח</th><th>פעילות אחרונה</th><th>נפתח</th></tr></thead><tbody>' +
      list.map((c) => {
        const p = casePct(c), act = caseActivity(c);
        return '<tr class="case-row' + (isClosed(c) ? ' closed' : '') + '" data-case="' + c.id + '">' +
          '<td><b>' + esc(c.clientName || '—') + '</b></td>' +
          '<td>' + esc(serviceLabel(c.serviceType)) + '</td>' +
          '<td style="direction:ltr;text-align:right">' + esc(c.clientPhone || c.clientEmail || '') + '</td>' +
          '<td><div class="case-progress"><div class="case-progress-bar"><span style="width:' + p + '%"></span></div><em>' + p + '%</em></div></td>' +
          '<td>' + caseStatusText(c) + '</td>' +
          '<td>' + (c.lastSentAt ? '✓ ' + fmtDate(c.lastSentAt) : '—') + (c.lastReminderAt ? '<br><small>תזכורת ' + fmtDate(c.lastReminderAt) + '</small>' : '') + '</td>' +
          '<td>' + (act ? fmtDate(act) : '—') + '</td>' +
          '<td>' + (c.createdAt ? fmtDate(c.createdAt) : '—') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  function renderCases() {
    const grid = $('cases-grid');
    const counts = { active: allCases.filter((c) => !isClosed(c)).length, closed: allCases.filter(isClosed).length };
    const fbar = $('cases-filter');
    const legacyTotal = allCases.reduce((n, c) => n + legacyFileCount(c), 0);
    if (fbar && !migrating) {   // בזמן העברה לא בונים את הסרגל מחדש (שומר את מד ההתקדמות)
      fbar.innerHTML = [
        ['active', 'פעילים', counts.active],
        ['closed', 'סגורים', counts.closed],
        ['all', 'הכל', allCases.length],
      ].map(([k, l, n]) => '<button type="button" class="cases-fbtn' + (casesFilter === k ? ' on' : '') + '" data-cf="' + k + '">' + l + ' (' + n + ')</button>').join('') +
        '<select class="user-filter" id="cases-type-f"><option value="">כל התחומים</option>' +
        SERVICE_TYPES.map((t) => '<option value="' + t.key + '"' + (casesTypeF === t.key ? ' selected' : '') + '>' + esc(t.label) + '</option>').join('') + '</select>' +
        '<input type="search" class="lead-search cases-search" id="cases-q" placeholder="חיפוש שם / טלפון…" value="' + esc(casesQ) + '">' +
        '<select class="user-filter" id="cases-sort" title="מיון">' + CASE_SORTS.map(([k, l]) => '<option value="' + k + '"' + (casesSort === k ? ' selected' : '') + '>' + l + '</option>').join('') + '</select>' +
        '<div class="cases-viewsw" role="group" aria-label="תצוגה">' + CASE_VIEWS.map(([k, l]) => '<button type="button" class="cases-fbtn' + (casesView === k ? ' on' : '') + '" data-cv="' + k + '" title="' + l.slice(2) + '">' + l + '</button>').join('') + '</div>' +
        (canManageCases && legacyTotal ? '<button type="button" class="cases-fbtn cases-migrate" id="cases-migrate" title="העברת קבצים שהועלו לפני 10/9/2026 לתיקיות על שם הלקוחות ב-Storage">🗂 סידור קבצים ישנים לפי שם לקוח (' + legacyTotal + ')</button>' : '');
      const mgAll = fbar.querySelector('#cases-migrate'); if (mgAll) mgAll.onclick = () => migrateAllCases(mgAll);
      fbar.querySelectorAll('[data-cf]').forEach((b) => b.onclick = () => { casesFilter = b.dataset.cf; renderCases(); });
      fbar.querySelectorAll('[data-cv]').forEach((b) => b.onclick = () => { casesView = b.dataset.cv; savePref('hp_cases_view', casesView); renderCases(); });
      fbar.querySelector('#cases-sort').addEventListener('change', (e) => { casesSort = e.target.value; savePref('hp_cases_sort', casesSort); renderCases(); });
      fbar.querySelector('#cases-type-f').addEventListener('change', (e) => { casesTypeF = e.target.value; renderCases(); });
      const qEl = fbar.querySelector('#cases-q');
      qEl.addEventListener('input', (e) => { casesQ = e.target.value.trim().toLowerCase(); renderCases(); const el = $('cases-q'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
    }
    const list = filteredCases();
    if (!allCases.length) { grid.innerHTML = '<div class="empty-state"><p>אין תיקים עדיין. פתחו תיק חדש כדי לשלוח ללקוח קישור להעלאת מסמכים.</p></div>'; return; }
    if (!list.length) { grid.innerHTML = '<div class="empty-state"><p>אין תיקים בקטגוריה הזו.</p></div>'; return; }
    grid.className = casesView === 'cards' ? 'editor-grid' : 'cases-view-' + casesView;
    if (casesView === 'table') grid.innerHTML = caseTableHTML(list);
    else if (casesView === 'groups') {
      // קבוצה לכל תחום, בסדר של SERVICE_TYPES; בתוך הקבוצה — לפי המיון שנבחר
      const groups = SERVICE_TYPES.map((t) => ({ t, rows: list.filter((c) => c.serviceType === t.key) })).filter((g) => g.rows.length);
      const other = list.filter((c) => !SERVICE_TYPES.some((t) => t.key === c.serviceType));
      if (other.length) groups.push({ t: { key: '', label: 'אחר' }, rows: other });
      grid.innerHTML = groups.map((g) =>
        '<section class="cases-group"><h3>' + esc(g.t.label) + ' <span>' + g.rows.length + '</span></h3><div class="editor-grid">' + g.rows.map(caseCardHTML).join('') + '</div></section>').join('');
    } else grid.innerHTML = list.map(caseCardHTML).join('');
    grid.querySelectorAll('[data-case]').forEach((el) =>
      el.addEventListener('click', () => openCaseModal(allCases.find((x) => x.id === el.dataset.case))));
    if (pendingOpenCase) {
      const fresh = allCases.find((x) => x.id === pendingOpenCase);
      if (fresh) { pendingOpenCase = null; openCaseModal(fresh); }
    }
  }

  // פתיחת תיק חדש (prefill — פתיחה מתוך כרטיס ליד)
  $('add-case').addEventListener('click', () => openNewCaseForm({}));
  // נושא הליד (מהטופס באתר / מפייסבוק / ידני) → סוג השירות של התיק, כדי שלא יצטרכו לבחור שוב
  const TOPIC_TO_SERVICE = {
    'הסדרי חוב': 'insolvency', 'חדלות פירעון': 'insolvency', 'מימון ומשכנתאות': 'mortgage', 'הבראה פיננסית': 'recovery',
    'ניהול חוב': 'debt', 'ייעוץ עסקי ואסטרטגיה': 'business', 'נדל"ן בישראל': 're_israel',
    'נדל"ן בחו"ל': 're_abroad', 'התחדשות עירונית': 'urban',
  };
  function serviceForTopic(topic) {
    const t = String(topic || '').trim();
    if (TOPIC_TO_SERVICE[t]) return TOPIC_TO_SERVICE[t];
    const hit = Object.keys(TOPIC_TO_SERVICE).find((k) => t.includes(k));
    return hit ? TOPIC_TO_SERVICE[hit] : '';
  }
  function openNewCaseForm(prefill) {
    prefill = prefill || {};
    $('modal-title').textContent = 'תיק לקוח חדש';
    const preSvc = serviceForTopic(prefill.topic);
    const preBiz = /בעל עסק|חברה/.test(String(prefill.audience || ''));
    const svcOpts = SERVICE_TYPES.map((s) => '<option value="' + s.key + '"' + (s.key === preSvc ? ' selected' : '') + '>' + esc(s.label) + '</option>').join('');
    $('modal-form').innerHTML =
      '<div class="field"><label>שם הלקוח</label><input type="text" data-k="clientName" value="' + esc(prefill.name || '') + '"></div>' +
      '<div class="field"><label>טלפון (לכניסה ב-SMS)</label><input type="tel" data-k="clientPhone" placeholder="050-0000000" style="direction:ltr" value="' + esc(prefill.phone || '') + '"></div>' +
      '<div class="field"><label>אימייל (לכניסה במייל)</label><input type="email" data-k="clientEmail" placeholder="you@example.com" style="direction:ltr" value="' + esc(prefill.email || '') + '"></div>' +
      '<div class="field"><label>סוג שירות</label><select data-k="serviceType">' + svcOpts + '</select></div>' +
      '<div class="field"><label style="display:flex;align-items:center;gap:.5rem;font-weight:400"><input type="checkbox" data-k="isBusiness" style="width:auto"' + (preBiz ? ' checked' : '') + '> ללקוח יש עסק (מוסיף מסמכים עסקיים)</label></div>';
    $('modal').hidden = false;
    $('modal-save').onclick = async () => {
      const g = (k) => { const el = $('modal-form').querySelector('[data-k="' + k + '"]'); return el ? el.value.trim() : ''; };
      const name = g('clientName'), phoneRaw = g('clientPhone'), emailRaw = g('clientEmail');
      const serviceType = g('serviceType');
      const isBusiness = $('modal-form').querySelector('[data-k="isBusiness"]').checked;
      const phone = phoneRaw ? caseToE164(phoneRaw) : '';
      const email = emailRaw ? emailRaw.toLowerCase() : '';
      if (!name) { alert('יש להזין שם לקוח.'); return; }
      if (!phone && !email) { alert('יש להזין טלפון או אימייל — לפיהם הלקוח נכנס לפורטל.'); return; }
      if (phoneRaw && !phone) { alert('מספר הטלפון אינו תקין.'); return; }
      $('modal-save').disabled = true;
      try {
        const ref = await fs.addDoc(fs.collection(db, 'cases'), {
          clientName: name, clientPhone: phone, clientEmail: email,
          serviceType, isBusiness, stage2Open: false, status: 'active',
          items: buildItems(serviceType, isBusiness),
          fromLead: prefill.leadId || '',
          createdBy: currentEmail, createdAt: fs.serverTimestamp(),
        });
        // רישום בכרטיס הליד שממנו נפתח התיק
        if (prefill.leadId) {
          const l = allLeads.find((x) => x.id === prefill.leadId);
          const act = ((l && l.activity) || []).slice();
          act.push({ at: nowISO(), by: currentEmail, action: 'פתח תיק לקוח בפורטל המסמכים' });
          fs.updateDoc(fs.doc(db, 'leads', prefill.leadId), { activity: act }).catch(() => {});
        }
        pendingOpenCase = ref.id;   // ייפתח אוטומטית כדי לשלוח ללקוח מיד
        closeModal();
      } catch (err) { alert('שגיאה: ' + err.message); }
      $('modal-save').disabled = false;
    };
  }

  /* ---- כרטיס תיק: מעקב, אישור/דחייה, פתיחת שלב 2 ---- */
  let currentCase = null;
  function openCaseModal(c) {
    if (!c) return;
    currentCase = c;
    $('cm-name').textContent = c.clientName || '—';
    $('cm-sub').innerHTML = esc(serviceLabel(c.serviceType)) +
      (c.clientPhone ? ' · <span style="direction:ltr">' + esc(c.clientPhone) + '</span>' : '') +
      (c.clientEmail ? ' · <span style="direction:ltr">' + esc(c.clientEmail) + '</span>' : '') +
      (c.isBusiness ? ' · בעל עסק' : '');
    $('cm-stage2-btn').textContent = c.stage2Open ? 'סגירת שלב 2' : 'פתיחת שלב 2 ללקוח';
    $('cm-client-done').hidden = !(c.clientDoneAt && !isClosed(c));
    if (c.clientDoneAt) $('cm-client-done').textContent = '📤 הלקוח סימן שסיים להעלות את המסמכים (' + fmtDate(c.clientDoneAt) + (c.clientDoneStage === 2 ? ' · שלב 2' : '') + ') — ממתין לבדיקה שלכם.';
    renderClosedState(c);
    renderSendBar(c);
    renderLawyerNote(c);
    renderConsentNote(c);
    fillDocCatalog();
    $('cm-add-pick').value = ''; $('cm-add-custom').value = ''; $('cm-add-custom').hidden = true;
    $('cm-add-stage').value = c.stage2Open ? '2' : '1';
    renderCaseItems(c);
    $('case-modal').hidden = false;
    if (tasks) tasks.refresh();
  }
  /* ---- הוספה/הסרה ידנית של מסמכים בתיק ---- */
  let catalogFilled = false;
  function fillDocCatalog() {
    if (catalogFilled) return;
    const sel = $('cm-add-pick');
    sel.innerHTML = '<option value="">— בחרו מסמך —</option>' +
      docCatalog().map((g) =>
        '<optgroup label="' + esc(g.group) + '">' +
        g.docs.map((l) => '<option value="' + esc(l) + '">' + esc(l) + '</option>').join('') +
        '</optgroup>').join('') +
      '<option value="__custom__">אחר — הקלדת שם המסמך…</option>';
    catalogFilled = true;
  }
  function newItemKey(items) {
    let k = 'add_' + Date.now().toString(36);
    while (items.some((it) => it.key === k)) k = 'add_' + Date.now().toString(36) + Math.floor(Math.random() * 999).toString(36);
    return k;
  }
  async function addCaseItem() {
    if (!currentCase) return;
    const pick = $('cm-add-pick').value;
    const label = pick === '__custom__' ? ($('cm-add-custom').value || '').trim() : pick;
    if (!label) { alert('בחרו מסמך מהרשימה או הקלידו שם מסמך.'); return; }
    const stage = +$('cm-add-stage').value === 2 ? 2 : 1;
    const items = (currentCase.items || []).slice();
    if (items.some((it) => it.label === label && it.stage === stage)) {
      alert('המסמך "' + label + '" כבר קיים בשלב הזה בתיק.'); return;
    }
    items.push({ key: newItemKey(items), label, stage, status: 'pending', files: [], custom: true });
    const btn = $('cm-add-btn'); btn.disabled = true;
    try {
      await fs.updateDoc(fs.doc(db, 'cases', currentCase.id), { items });
      currentCase.items = items;
      $('cm-add-pick').value = ''; $('cm-add-custom').value = ''; $('cm-add-custom').hidden = true;
      renderCaseItems(currentCase); renderSendBar(currentCase);
    } catch (e) { alert('שגיאה: ' + e.message); }
    btn.disabled = false;
  }
  async function removeCaseItem(gi) {
    if (!currentCase) return;
    const items = (currentCase.items || []).slice();
    const it = items[gi]; if (!it) return;
    const hasFiles = (it.files || []).length;
    const msg = hasFiles
      ? 'להסיר את "' + it.label + '" מהתיק? הלקוח כבר העלה ' + hasFiles + ' קבצים — הם יישארו ב-Storage אך לא יוצגו יותר.'
      : 'להסיר את "' + it.label + '" מהתיק?';
    if (!confirm(msg)) return;
    items.splice(gi, 1);
    try {
      await fs.updateDoc(fs.doc(db, 'cases', currentCase.id), { items });
      currentCase.items = items;
      renderCaseItems(currentCase); renderSendBar(currentCase);
    } catch (e) { alert('שגיאה: ' + e.message); }
  }

  function renderCaseItems(c) {
    const items = c.items || [];
    const closed = isClosed(c);
    const row = (it, gi) => {
      const files = (it.files || []).map((f, fi) =>
        '<span class="file-chip-wrap"><a class="file-chip' + (f.by ? ' staff' : '') + '" href="' + esc(safeUrl(f.url)) + '" target="_blank" rel="noopener" title="' +
          esc((f.by ? 'הועלה ע״י ' + displayName(f.by) : 'הועלה ע״י הלקוח') + (f.at ? ' · ' + fmtDate(f.at) : '')) + '">📄 ' + esc(f.name) + '</a>' +
        (closed ? '' : '<button class="file-del" type="button" data-fdel="' + gi + ':' + fi + '" title="מחיקת הקובץ מהתיק">✕</button>') + '</span>').join('');
      const st = it.status === 'received' ? '<span class="pill received">✓ התקבל</span>'
        : it.status === 'rejected' ? '<span class="pill rejected">✕ נדחה</span>'
        : '<span class="pill pending">ממתין</span>';
      return '<div class="cm-item">' +
        '<div class="cm-item-head"><span>' + esc(it.label) + '</span>' + st + '</div>' +
        (files ? '<div class="file-list">' + files + '</div>' : '<div class="cm-nofiles">טרם הועלו קבצים</div>') +
        (it.status === 'rejected' && it.rejectReason ? '<div class="reject-reason">סיבה: ' + esc(it.rejectReason) + '</div>' : '') +
        '<div class="cm-item-actions">' +
          '<button class="btn-ghost" data-approve="' + gi + '">אישור</button>' +
          '<button class="btn-ghost" data-reject="' + gi + '">דחייה</button>' +
          (it.status !== 'pending' ? '<button class="btn-ghost" data-reset="' + gi + '">איפוס</button>' : '') +
          (closed ? '' : '<button class="btn-ghost cm-upload" data-upload="' + gi + '" title="העלאת קובץ בשם הלקוח (PDF / תמונה)">⬆ העלאת קובץ</button>') +
          '<button class="btn-ghost cm-remove" data-remove="' + gi + '" title="הסרת המסמך מהתיק">הסרה</button>' +
        '</div><div class="cm-upload-prog" data-uprog="' + gi + '" hidden></div></div>';
    };
    const s1 = items.map((it, i) => ({ it, i })).filter((x) => x.it.stage === 1);
    const s2 = items.map((it, i) => ({ it, i })).filter((x) => x.it.stage === 2);
    let html = '<div class="cm-group"><h4>מסמכים ראשוניים</h4>' + s1.map((x) => row(x.it, x.i)).join('') + '</div>';
    if (s2.length) html += '<div class="cm-group"><h4>שלב 2 — מסמכים משלימים' + (c.stage2Open ? '' : ' (טרם נפתח ללקוח)') + '</h4>' + s2.map((x) => row(x.it, x.i)).join('') + '</div>';
    $('cm-items').innerHTML = html;
    const setStatus = async (gi, status, reason) => {
      const arr = (currentCase.items || []).slice();
      arr[gi] = { ...arr[gi], status, rejectReason: reason || '' };
      try { await fs.updateDoc(fs.doc(db, 'cases', currentCase.id), { items: arr }); currentCase.items = arr; renderCaseItems(currentCase); }
      catch (e) { alert('שגיאה: ' + e.message); }
    };
    $('cm-items').querySelectorAll('[data-remove]').forEach((b) => b.onclick = () => removeCaseItem(+b.dataset.remove));
    $('cm-items').querySelectorAll('[data-approve]').forEach((b) => b.onclick = () => setStatus(+b.dataset.approve, 'received'));
    $('cm-items').querySelectorAll('[data-reset]').forEach((b) => b.onclick = () => setStatus(+b.dataset.reset, 'pending'));
    $('cm-items').querySelectorAll('[data-reject]').forEach((b) => b.onclick = () => {
      const r = prompt('סיבת הדחייה (תוצג ללקוח):', ''); if (r === null) return; setStatus(+b.dataset.reject, 'rejected', r.trim());
    });
    $('cm-items').querySelectorAll('[data-upload]').forEach((b) => b.onclick = () => { uploadIdx = +b.dataset.upload; const inp = $('cm-file'); inp.value = ''; inp.click(); });
    $('cm-items').querySelectorAll('[data-fdel]').forEach((b) => b.onclick = () => { const [gi, fi] = b.dataset.fdel.split(':').map(Number); deleteCaseFile(gi, fi); });
  }
  /* ---- העלאת מסמכים ע"י הצוות (בשם הלקוח) + מחיקת קובץ ---- */
  let uploadIdx = -1;
  $('cm-file').addEventListener('change', () => {
    const files = Array.from($('cm-file').files || []);
    if (files.length && uploadIdx >= 0) staffUpload(uploadIdx, files);
  });
  async function staffUpload(gi, files) {
    const c = currentCase; if (!c) return;
    if (isClosed(c)) { alert('התיק סגור — פתחו אותו מחדש כדי להעלות מסמכים.'); return; }
    const item = (c.items || [])[gi]; if (!item) return;
    const prog = $('cm-items').querySelector('[data-uprog="' + gi + '"]');
    const say = (t, err) => { if (prog) { prog.hidden = false; prog.className = 'cm-upload-prog' + (err ? ' err' : ''); prog.textContent = t; } };
    say('מעלה ' + files.length + ' ' + (files.length === 1 ? 'קובץ' : 'קבצים') + '…');
    try {
      const uploaded = [];
      for (const file of files) {
        if (file.size > 20 * 1024 * 1024) throw new Error('הקובץ ' + file.name + ' גדול מ-20MB.');
        if (!/^(image\/|application\/pdf$)/.test(file.type)) throw new Error('הקובץ ' + file.name + ' אינו PDF או תמונה.');
        const path = storagePath(c, item, file.name);
        const sref = st.ref(storage, path);
        await st.uploadBytes(sref, file, { contentType: file.type });
        const url = await st.getDownloadURL(sref);
        uploaded.push({ name: file.name, path, url, size: file.size, at: nowISO(), by: currentEmail });
      }
      const items = (c.items || []).slice();
      // הצוות העלה בעצמו = המסמך התקבל
      items[gi] = { ...item, status: 'received', rejectReason: '', files: [...(item.files || []), ...uploaded] };
      await fs.updateDoc(fs.doc(db, 'cases', c.id), { items });
      c.items = items; renderCaseItems(c); renderSendBar(c);
    } catch (e) { say('ההעלאה נכשלה: ' + (e && e.message ? e.message : e), true); console.warn('staff upload', e); }
  }
  /* הוספת קבצים למסמך בתיק מחוץ לכרטיס התיק (לשונית "המרת מסמכים") — אותה שמירה כמו staffUpload */
  async function attachToCase(caseId, itemKey, files) {
    const c = allCases.find((x) => x.id === caseId); if (!c) throw new Error('התיק לא נמצא.');
    if (isClosed(c)) throw new Error('התיק סגור — פתחו אותו מחדש כדי להוסיף מסמכים.');
    const item = (c.items || []).find((x) => x.key === itemKey); if (!item) throw new Error('המסמך כבר לא קיים בתיק.');
    const uploaded = [];
    for (const file of files) {
      if (file.size > 20 * 1024 * 1024) throw new Error('הקובץ ' + file.name + ' גדול מ-20MB — המירו באיכות רגילה או פצלו לכמה קבצים.');
      const path = storagePath(c, item, file.name);
      const sref = st.ref(storage, path);
      await st.uploadBytes(sref, file, { contentType: file.type });
      const url = await st.getDownloadURL(sref);
      uploaded.push({ name: file.name, path, url, size: file.size, at: nowISO(), by: currentEmail });
    }
    // כותבים על בסיס המצב העדכני של התיק (ייתכן שהלקוח העלה בינתיים)
    const cur = allCases.find((x) => x.id === caseId) || c;
    const items = (cur.items || []).slice();
    const gi = items.findIndex((x) => x.key === itemKey); if (gi < 0) throw new Error('המסמך הוסר מהתיק בזמן ההעלאה.');
    items[gi] = { ...items[gi], status: 'received', rejectReason: '', files: [...(items[gi].files || []), ...uploaded] };
    await fs.updateDoc(fs.doc(db, 'cases', caseId), { items });
  }
  async function deleteCaseFile(gi, fi) {
    const c = currentCase; if (!c) return;
    const item = (c.items || [])[gi]; const f = item && (item.files || [])[fi]; if (!f) return;
    if (!confirm('למחוק את הקובץ "' + f.name + '" מהתיק? הקובץ יימחק לצמיתות גם מהאחסון.')) return;
    try {
      if (f.path) { try { await st.deleteObject(st.ref(storage, f.path)); } catch (e) { if (e.code !== 'storage/object-not-found') throw e; } }
      const items = (c.items || []).slice();
      const files = (item.files || []).filter((_, i) => i !== fi);
      items[gi] = { ...item, files, status: files.length ? item.status : 'pending', rejectReason: files.length ? item.rejectReason || '' : '' };
      await fs.updateDoc(fs.doc(db, 'cases', c.id), { items });
      c.items = items; renderCaseItems(c); renderSendBar(c);
    } catch (e) { alert('שגיאה במחיקה: ' + e.message); }
  }
  /* ---- סגירת תיק / פתיחה מחדש ---- */
  function renderClosedState(c) {
    const closed = isClosed(c);
    // נציג רואה ומטפל בתיק, אך אינו סוגר ואינו מוחק
    $('cm-close-btn').hidden = !canManageCases;
    $('cm-delete').hidden = !canDeleteCase;
    $('cm-close-btn').textContent = closed ? 'פתיחת התיק מחדש' : 'סגירת תיק';
    $('cm-close-btn').className = closed ? 'btn-ghost' : 'btn-ghost cm-closebtn';
    const note = $('cm-closed-note');
    note.hidden = !closed;
    if (closed) {
      note.textContent = 'התיק סגור' + (c.closedAt ? ' · ' + fmtDate(c.closedAt) : '') +
        (c.closedBy ? ' · ' + displayName(c.closedBy) : '') + ' — הלקוח רואה אותו לצפייה בלבד, ללא אפשרות העלאה.';
    }
    // בתיק סגור אין טעם לבקש מסמכים נוספים
    $('cm-add-btn').disabled = closed;
    $('cm-add-pick').disabled = closed;
    $('cm-add-stage').disabled = closed;
    $('cm-send-wa').disabled = closed || !c.clientPhone;
    $('cm-send-mail').disabled = closed || !c.clientEmail;
    $('cm-remind').disabled = closed || !(c.clientPhone || c.clientEmail);
    $('cm-stage2-btn').disabled = closed;
  }
  $('cm-close-btn').addEventListener('click', async () => {
    if (!currentCase) return;
    const closed = isClosed(currentCase);
    const missing = caseMissingItems(currentCase).length;
    if (!closed) {
      const warn = missing
        ? 'בתיק עדיין חסרים ' + missing + ' מסמכים. לסגור בכל זאת?\nהלקוח לא יוכל להעלות עוד, והתיק יעבור לתצוגת "סגורים".'
        : 'לסגור את התיק? הלקוח לא יוכל להעלות עוד מסמכים.';
      if (!confirm(warn)) return;
    }
    const upd = closed
      ? { status: 'active', closedAt: '', closedBy: '' }
      : { status: 'closed', closedAt: nowISO(), closedBy: currentEmail };
    try {
      await fs.updateDoc(fs.doc(db, 'cases', currentCase.id), upd);
      Object.assign(currentCase, upd);
      renderClosedState(currentCase);
    } catch (e) { alert('שגיאה: ' + e.message); }
  });

  $('cm-add-pick').addEventListener('change', () => {
    const custom = $('cm-add-pick').value === '__custom__';
    $('cm-add-custom').hidden = !custom;
    if (custom) $('cm-add-custom').focus();
  });
  $('cm-add-custom').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addCaseItem(); } });
  $('cm-add-btn').addEventListener('click', addCaseItem);
  /* ---- העברת מסמכים לעו״ד: בחירת מסמכים + הודעה עם קישורי הורדה (ללא backend, ללא עלות) ---- */
  const LW_KEY = 'hp_lawyer_contact';
  function lwLoadContact() { try { return JSON.parse(localStorage.getItem(LW_KEY) || '{}'); } catch (e) { return {}; } }
  function lwSaveContact() { try { localStorage.setItem(LW_KEY, JSON.stringify({ email: $('lw-email').value.trim(), phone: $('lw-phone').value.trim() })); } catch (e) {} }
  function lwSelected() { return Array.from($('lw-items').querySelectorAll('input[data-gi]:checked')).map((i) => +i.dataset.gi); }
  function lawyerMessage(c, sel) {
    const items = c.items || [];
    const got = sel.map((gi) => items[gi]).filter(Boolean);
    let msg = 'שלום, מצורפים מסמכי הלקוח מתיק ' + serviceLabel(c.serviceType) + ' — הורייזון פסגות גרופ\n';
    msg += 'לקוח: ' + (c.clientName || '') + (c.clientPhone ? ' · ' + c.clientPhone : '') + (c.clientEmail ? ' · ' + c.clientEmail : '') + '\n';
    const note = $('lw-note').value.trim();
    if (note) msg += '\n' + note + '\n';
    msg += '\n';
    got.forEach((it) => {
      msg += '▸ ' + it.label + (it.status === 'received' ? '' : ' (טרם אושר)') + ':\n';
      (it.files || []).forEach((f) => { const u = safeUrl(f.url); if (u !== '#') msg += '   ' + f.name + ' — ' + u + '\n'; });
    });
    if (!got.length) msg += '(לא נבחרו מסמכים)\n';
    if ($('lw-missing').checked) {
      const missing = items.filter((it) => (it.stage === 1 || c.stage2Open) && !(it.files || []).length);
      if (missing.length) msg += '\nטרם התקבלו מהלקוח: ' + missing.map((it) => it.label).join(', ') + '\n';
    }
    msg += '\nבברכה,\n' + displayName(currentEmail) + ' · הורייזון פסגות גרופ';
    return msg;
  }
  function lwRefresh() {
    const c = currentCase; if (!c) return;
    const sel = lwSelected();
    const nFiles = sel.reduce((n, gi) => n + (((c.items || [])[gi] || {}).files || []).length, 0);
    $('lw-count').textContent = sel.length ? sel.length + ' מסמכים · ' + nFiles + ' קבצים' : 'לא נבחר דבר';
    $('lw-preview').value = lawyerMessage(c, sel);
    const none = !sel.length;
    $('lw-wa').disabled = none; $('lw-mail').disabled = none; $('lw-copy').disabled = none;
  }
  function openLawyerModal(c) {
    const items = c.items || [];
    const withFiles = items.map((it, gi) => ({ it, gi })).filter((x) => (x.it.files || []).length);
    if (!withFiles.length) { alert('אין עדיין מסמכים בתיק להעברה.'); return; }
    $('lw-sub').textContent = (c.clientName || '') + ' · ' + serviceLabel(c.serviceType);
    const grp = (title, arr) => !arr.length ? '' : '<h5>' + title + '</h5>' + arr.map((x) => {
      const f = x.it.files || [];
      const pill = x.it.status === 'received' ? '<span class="pill received">✓ אושר</span>'
        : x.it.status === 'rejected' ? '<span class="pill rejected">✕ נדחה</span>'
        : '<span class="pill pending">ממתין לבדיקה</span>';
      // נדחה — לא מסומן כברירת מחדל
      return '<label class="lw-item"><input type="checkbox" data-gi="' + x.gi + '"' + (x.it.status === 'rejected' ? '' : ' checked') +
        '><span><b>' + esc(x.it.label) + '</b><small>' + f.map((y) => esc(y.name)).join(' · ') + '</small></span>' + pill + '</label>';
    }).join('');
    $('lw-items').innerHTML = grp('מסמכים ראשוניים', withFiles.filter((x) => x.it.stage !== 2)) + grp('שלב 2 — מסמכים משלימים', withFiles.filter((x) => x.it.stage === 2));
    const saved = lwLoadContact();
    $('lw-email').value = saved.email || ''; $('lw-phone').value = saved.phone || '';
    $('lw-note').value = ''; $('lw-missing').checked = true;
    lwRefresh();
    $('lawyer-modal').hidden = false;
  }
  $('cm-lawyer').addEventListener('click', () => {
    const c = currentCase; if (!c) return;
    // ההסכמה הראשית של הלקוח (נוסח 2026-09-22.v2) כוללת העברה לעו"ד — אין אישור נפרד
    openLawyerModal(c);
  });
  $('lw-items').addEventListener('change', lwRefresh);
  $('lw-note').addEventListener('input', lwRefresh);
  $('lw-missing').addEventListener('change', lwRefresh);
  $('lw-all').addEventListener('click', () => { $('lw-items').querySelectorAll('input').forEach((i) => i.checked = true); lwRefresh(); });
  $('lw-none').addEventListener('click', () => { $('lw-items').querySelectorAll('input').forEach((i) => i.checked = false); lwRefresh(); });
  const closeLw = () => { $('lawyer-modal').hidden = true; };
  $('lw-close').addEventListener('click', closeLw);
  $('lw-cancel').addEventListener('click', closeLw);
  $('lawyer-modal').addEventListener('click', (e) => { if (e.target === $('lawyer-modal')) closeLw(); });
  async function lwSend(via) {
    const c = currentCase; if (!c) return;
    const sel = lwSelected(); if (!sel.length) return;
    const msg = lawyerMessage(c, sel);
    const labels = sel.map((gi) => ((c.items || [])[gi] || {}).label || '');
    lwSaveContact();
    const email = $('lw-email').value.trim(), phone = $('lw-phone').value.trim();
    const long = msg.length >= 1500;   // mailto לא סוחב גוף ארוך — מעתיקים ללוח במקום
    if (via === 'copy' || (via === 'email' && long)) {
      try { await navigator.clipboard.writeText(msg); } catch (e) { window.prompt('העתיקו את ההודעה:', msg); }
    }
    if (via === 'whatsapp') {
      window.open('https://wa.me/' + (phone ? phoneIntl(phone) : '') + '?text=' + encodeURIComponent(msg), '_blank', 'noopener');
    } else if (via === 'email') {
      const subj = 'מסמכי לקוח — ' + (c.clientName || '') + ' · ' + serviceLabel(c.serviceType);
      if (long) alert('ההודעה ארוכה — הועתקה ללוח. הדביקו אותה בגוף המייל שייפתח.');
      window.location.href = 'mailto:' + email + '?subject=' + encodeURIComponent(subj) + (long ? '' : '&body=' + encodeURIComponent(msg));
    } else {
      alert('ההודעה עם ' + sel.length + ' מסמכים הועתקה ללוח.');
    }
    const entry = { at: nowISO(), by: currentEmail, via, items: labels, to: via === 'email' ? email : via === 'whatsapp' ? phone : '' };
    const local = { lawyerSentAt: entry.at, lawyerSentBy: currentEmail, lawyerSentVia: via, lawyerSentItems: labels };
    try {
      await fs.updateDoc(fs.doc(db, 'cases', c.id), { ...local, lawyerLog: fs.arrayUnion(entry) });
      Object.assign(c, local, { lawyerLog: [...(c.lawyerLog || []), entry] });
      renderLawyerNote(c);
    } catch (e) { console.warn(e); }
    closeLw();
  }
  $('lw-wa').addEventListener('click', () => lwSend('whatsapp'));
  $('lw-mail').addEventListener('click', () => lwSend('email'));
  $('lw-copy').addEventListener('click', () => lwSend('copy'));
  /* ---- מצב ההסכמה המתועדת של הלקוח ---- */
  function consentVia(v) { return !v ? '' : v.startsWith('sms:') ? 'SMS ' + v.slice(4) : v.startsWith('email:') ? 'מייל ' + v.slice(6) : v; }
  function renderConsentNote(c) {
    const n = $('cm-consent'); if (!n) return;
    n.hidden = false;
    if (c.consentAt) {
      n.className = 'cm-consent ok';
      n.textContent = '✅ הסכמה מתועדת ' + fmtDate(c.consentAt) + (c.consentVia ? ' · ' + consentVia(c.consentVia) : '') + (c.consentVersion ? ' · נוסח ' + c.consentVersion : '') + ' · כולל העברה לעו״ד';
    } else if (isClosed(c)) { n.hidden = true; }
    else {
      n.className = 'cm-consent warn';
      n.textContent = '⚠️ הלקוח טרם אישר את הודעת הפרטיות — התהליך יתחיל רק אחרי אישור בפורטל (מסך ההסכמה מופיע לו בכניסה הראשונה).';
    }
  }
  function renderLawyerNote(c) {
    const n = $('cm-lawyer-note'); if (!n) return;
    n.hidden = !c.lawyerSentAt;
    if (!c.lawyerSentAt) return;
    const via = c.lawyerSentVia === 'email' ? 'במייל' : c.lawyerSentVia === 'whatsapp' ? 'בוואטסאפ' : 'בהעתקה';
    const its = c.lawyerSentItems || [];
    const times = (c.lawyerLog || []).length;
    n.textContent = '📎 הועבר לעו״ד ' + via + ' · ' + fmtDate(c.lawyerSentAt) + (c.lawyerSentBy ? ' · ' + displayName(c.lawyerSentBy) : '') +
      (its.length ? ' · ' + its.length + ' מסמכים: ' + its.join(', ') : '') + (times > 1 ? ' (העברה מס׳ ' + times + ')' : '');
  }
  $('cm-close').addEventListener('click', () => $('case-modal').hidden = true);
  $('cm-cancel').addEventListener('click', () => $('case-modal').hidden = true);
  $('case-modal').addEventListener('click', (e) => { if (e.target === $('case-modal')) $('case-modal').hidden = true; });
  $('cm-stage2-btn').addEventListener('click', async () => {
    if (!currentCase) return;
    try {
      const opening = !currentCase.stage2Open;
      // פתיחת שלב 2 = נדרשים מסמכים חדשים → מאפסים את "הלקוח סיים"
      const upd2 = opening ? { stage2Open: true, clientDoneAt: '', clientDoneStage: '' } : { stage2Open: false };
      await fs.updateDoc(fs.doc(db, 'cases', currentCase.id), upd2);
      if (opening) { currentCase.clientDoneAt = ''; currentCase.clientDoneStage = ''; $('cm-client-done').hidden = true; }
      currentCase.stage2Open = !currentCase.stage2Open;
      $('cm-stage2-btn').textContent = currentCase.stage2Open ? 'סגירת שלב 2' : 'פתיחת שלב 2 ללקוח';
      renderSendBar(currentCase);
      renderCaseItems(currentCase);
    } catch (e) { alert('שגיאה: ' + e.message); }
  });
  $('cm-delete').addEventListener('click', async () => {
    if (currentCase && confirm('למחוק את התיק לצמיתות? הקבצים שהועלו יישארו ב-Storage.')) {
      try { await fs.deleteDoc(fs.doc(db, 'cases', currentCase.id)); $('case-modal').hidden = true; }
      catch (e) { alert('שגיאה: ' + e.message); }
    }
  });

  /* ============================================================
     עסקאות
     ============================================================ */
  const DEAL_FIELDS = [
    { k: 'title_he', l: 'כותרת (עברית)', t: 'text' },
    { k: 'title_en', l: 'Title (English)', t: 'text' },
    { k: 'desc_he', l: 'תיאור (עברית)', t: 'textarea' },
    { k: 'desc_en', l: 'Description (English)', t: 'textarea' },
    { k: 'category_he', l: 'קטגוריה (עברית)', t: 'text' },
    { k: 'category_en', l: 'Category (English)', t: 'text' },
    { k: 'location', l: 'מיקום', t: 'text' },
    { k: 'amount', l: 'היקף / סכום', t: 'text', hint: 'לדוגמה: ₪620,000' },
    { k: 'year', l: 'שנה', t: 'text' },
    { k: 'image', l: 'נתיב תמונה', t: 'text', hint: 'לדוגמה: /assets/images/deals/deal1.jpg' },
  ];
  let allDeals = [];
  function listenDeals() {
    track(fs.onSnapshot(fs.query(fs.collection(db, 'deals'), fs.orderBy('order', 'asc')), (snap) => {
      allDeals = snap.docs.map((d) => ({ ...d.data(), id: d.id })); renderDeals();
    }, (err) => { console.warn(err); $('deals-grid').innerHTML = '<p class="empty-state">שגיאה בטעינה.</p>'; }));
  }
  function renderDeals() {
    const grid = $('deals-grid');
    if (!allDeals.length) {
      grid.innerHTML = '<div class="empty-state"><p>אין עסקאות במערכת עדיין.</p><button class="crm-btn" style="width:auto;margin-top:12px" id="seed-deals">ייבוא העסקאות הקיימות מהאתר</button></div>';
      const sb = $('seed-deals');
      if (sb) sb.addEventListener('click', async () => {
        sb.disabled = true; sb.textContent = 'מייבא…';
        try {
          const r = await fetch('/data/deals.json', { cache: 'no-cache' }); const data = await r.json(); const deals = (data && data.deals) || [];
          for (let i = 0; i < deals.length; i++) await fs.addDoc(fs.collection(db, 'deals'), { ...deals[i], order: i, createdAt: fs.serverTimestamp() });
          alert('יובאו ' + deals.length + ' עסקאות בהצלחה.');
        } catch (err) { alert('שגיאה בייבוא: ' + err.message); sb.disabled = false; sb.textContent = 'ייבוא העסקאות הקיימות מהאתר'; }
      });
      return;
    }
    grid.innerHTML = allDeals.map((d) => `<div class="editor-card">`+
      (d.image ? `<img class="ec-img" src="${esc(d.image)}" alt="" onerror="this.style.display='none'">` : '')+
      `<span class="ec-cat">${esc(d.category_he || '')}</span><span class="ec-title">${esc(d.title_he || '(ללא כותרת)')}</span>`+
      `<span class="ec-meta">${esc([d.location, d.amount, d.year].filter(Boolean).join(' · '))}</span>`+
      `<div class="ec-actions"><button class="crm-btn" style="width:auto;font-size:.85rem;padding:.5em 1em" data-edit-deal="${d.id}">עריכה</button>`+
      `<button class="icon-btn danger" data-del-deal="${d.id}" title="מחיקה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div></div>`).join('');
    grid.querySelectorAll('[data-edit-deal]').forEach((b) => b.addEventListener('click', () => openDealModal(allDeals.find((x) => x.id === b.dataset.editDeal))));
    grid.querySelectorAll('[data-del-deal]').forEach((b) => b.addEventListener('click', () => { if (confirm('למחוק את העסקה?')) fs.deleteDoc(fs.doc(db,'deals',b.dataset.delDeal)); }));
  }
  $('add-deal').addEventListener('click', () => openDealModal(null));
  function openDealModal(deal) {
    const editing = !!deal;
    $('modal-title').textContent = editing ? 'עריכת עסקה' : 'עסקה חדשה';
    $('modal-form').innerHTML = DEAL_FIELDS.map((f) => {
      const v = editing ? (deal[f.k] || '') : '';
      const input = f.t === 'textarea' ? `<textarea data-k="${f.k}">${esc(v)}</textarea>` : `<input type="text" data-k="${f.k}" value="${esc(v)}">`;
      return `<div class="field"><label>${f.l}</label>${input}${f.hint?`<div class="field-hint">${f.hint}</div>`:''}</div>`;
    }).join('');
    $('modal').hidden = false;
    $('modal-save').onclick = async () => {
      const data = {}; $('modal-form').querySelectorAll('[data-k]').forEach((el) => { data[el.dataset.k] = el.value.trim(); });
      $('modal-save').disabled = true;
      try {
        if (editing) await fs.updateDoc(fs.doc(db, 'deals', deal.id), data);
        else await fs.addDoc(fs.collection(db, 'deals'), { ...data, order: allDeals.length, createdAt: fs.serverTimestamp() });
        closeModal();
      } catch (err) { alert('שגיאה בשמירה: ' + err.message); }
      $('modal-save').disabled = false;
    };
  }
  function closeModal() { $('modal').hidden = true; $('modal-form').innerHTML = ''; }
  $('modal-cancel').addEventListener('click', closeModal);
  $('modal').addEventListener('click', (e) => { if (e.target === $('modal')) closeModal(); });

  /* ============================================================
     המלצות לקוחות
     ============================================================ */
  const TESTI_FIELDS = [
    { k: 'quote_he', l: 'ציטוט (עברית)', t: 'textarea' },
    { k: 'quote_en', l: 'Quote (English)', t: 'textarea' },
    { k: 'name', l: 'שם', t: 'text' },
    { k: 'role_he', l: 'תפקיד (עברית)', t: 'text', hint: 'לדוגמה: משקיע פרטי, ת"א' },
    { k: 'role_en', l: 'Role (English)', t: 'text' },
    { k: 'initials', l: 'ראשי תיבות', t: 'text', hint: 'לדוגמה: א.כ' },
  ];
  let allTesti = [];
  function listenTestimonials() {
    track(fs.onSnapshot(fs.query(fs.collection(db, 'testimonials'), fs.orderBy('order', 'asc')), (snap) => {
      allTesti = snap.docs.map((d) => ({ ...d.data(), id: d.id })); renderTestimonials();
    }, (err) => { console.warn(err); $('testimonials-grid').innerHTML = '<p class="empty-state">שגיאה בטעינה.</p>'; }));
  }
  function renderTestimonials() {
    const grid = $('testimonials-grid');
    if (!allTesti.length) {
      grid.innerHTML = '<div class="empty-state"><p>אין המלצות במערכת עדיין.</p><button class="crm-btn" style="width:auto;margin-top:12px" id="seed-testi">ייבוא ההמלצות הקיימות מהאתר</button></div>';
      const sb = $('seed-testi');
      if (sb) sb.addEventListener('click', async () => {
        sb.disabled = true; sb.textContent = 'מייבא…';
        try {
          const r = await fetch('/data/testimonials.json', { cache: 'no-cache' }); const data = await r.json(); const items = (data && data.testimonials) || [];
          for (let i = 0; i < items.length; i++) await fs.addDoc(fs.collection(db, 'testimonials'), { ...items[i], order: i });
          alert('יובאו ' + items.length + ' המלצות בהצלחה.');
        } catch (err) { alert('שגיאה בייבוא: ' + err.message); sb.disabled = false; sb.textContent = 'ייבוא ההמלצות הקיימות מהאתר'; }
      });
      return;
    }
    grid.innerHTML = allTesti.map((t) => `<div class="editor-card">`+
      `<span class="ec-cat">${esc(t.initials || '')}</span><span class="ec-title">${esc(t.name || '(ללא שם)')}</span>`+
      `<span class="ec-meta">${esc(t.role_he || '')}</span>`+
      `<p style="font-size:var(--fs-sm);color:var(--color-charcoal-soft);margin:0">${esc((t.quote_he || '').slice(0, 90))}…</p>`+
      `<div class="ec-actions"><button class="crm-btn" style="width:auto;font-size:.85rem;padding:.5em 1em" data-edit-testi="${t.id}">עריכה</button>`+
      `<button class="icon-btn danger" data-del-testi="${t.id}" title="מחיקה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div></div>`).join('');
    grid.querySelectorAll('[data-edit-testi]').forEach((b) => b.addEventListener('click', () => openTestiModal(allTesti.find((x) => x.id === b.dataset.editTesti))));
    grid.querySelectorAll('[data-del-testi]').forEach((b) => b.addEventListener('click', () => { if (confirm('למחוק את ההמלצה?')) fs.deleteDoc(fs.doc(db,'testimonials',b.dataset.delTesti)); }));
  }
  $('add-testimonial').addEventListener('click', () => openTestiModal(null));
  function openTestiModal(item) {
    const editing = !!item;
    $('modal-title').textContent = editing ? 'עריכת המלצה' : 'המלצה חדשה';
    $('modal-form').innerHTML = TESTI_FIELDS.map((f) => {
      const v = editing ? (item[f.k] || '') : '';
      const input = f.t === 'textarea' ? `<textarea data-k="${f.k}">${esc(v)}</textarea>` : `<input type="text" data-k="${f.k}" value="${esc(v)}">`;
      return `<div class="field"><label>${f.l}</label>${input}${f.hint?`<div class="field-hint">${f.hint}</div>`:''}</div>`;
    }).join('');
    $('modal').hidden = false;
    $('modal-save').onclick = async () => {
      const data = {}; $('modal-form').querySelectorAll('[data-k]').forEach((el) => { data[el.dataset.k] = el.value.trim(); });
      $('modal-save').disabled = true;
      try {
        if (editing) await fs.updateDoc(fs.doc(db, 'testimonials', item.id), data);
        else await fs.addDoc(fs.collection(db, 'testimonials'), { ...data, order: allTesti.length });
        closeModal();
      } catch (err) { alert('שגיאה בשמירה: ' + err.message); }
      $('modal-save').disabled = false;
    };
  }

  /* ============================================================
     מנוע גנרי לניהול תוכן (צוות / שאלות נפוצות / ...)
     ============================================================ */
  function contentCollection(o) {
    let items = [];
    function listen() {
      track(fs.onSnapshot(fs.query(fs.collection(db, o.name), fs.orderBy('order', 'asc')), (snap) => {
        items = snap.docs.map((d) => ({ ...d.data(), id: d.id })); render();
      }, (err) => { console.warn(err); $(o.gridId).innerHTML = '<p class="empty-state">שגיאה בטעינה.</p>'; }));
    }
    function render() {
      const grid = $(o.gridId);
      if (!items.length) {
        grid.innerHTML = `<div class="empty-state"><p>אין ${o.labelPlural} במערכת עדיין.</p><button class="crm-btn" style="width:auto;margin-top:12px" id="seed-${o.name}">ייבוא ה${o.labelPlural} הקיימים מהאתר</button></div>`;
        const sb = $('seed-' + o.name);
        if (sb) sb.addEventListener('click', async () => {
          sb.disabled = true; sb.textContent = 'מייבא…';
          try {
            const r = await fetch(o.seedPath, { cache: 'no-cache' }); const data = await r.json(); const arr = (data && data[o.seedKey]) || [];
            for (let i = 0; i < arr.length; i++) { const { id: _slug, ...rest } = arr[i]; await fs.addDoc(fs.collection(db, o.name), { ...rest, order: i }); }
            alert('יובאו ' + arr.length + ' פריטים בהצלחה.');
          } catch (err) { alert('שגיאה בייבוא: ' + err.message); sb.disabled = false; sb.textContent = 'ייבוא ה' + o.labelPlural + ' הקיימים מהאתר'; }
        });
        return;
      }
      grid.innerHTML = items.map(o.card).join('');
      grid.querySelectorAll('[data-edit]').forEach((b) => b.addEventListener('click', () => openModal(items.find((x) => x.id === b.dataset.edit))));
      grid.querySelectorAll('[data-del]').forEach((b) => b.addEventListener('click', () => { if (confirm('למחוק פריט זה?')) fs.deleteDoc(fs.doc(db, o.name, b.dataset.del)); }));
      addMoveButtons();

      // חיצי סדר על כל כרטיס — נשתלים אחרי הרינדור כדי שלא צריך לשנות כל תבנית כרטיס
      function addMoveButtons() {
        const cards = grid.children;
        for (let i = 0; i < cards.length; i++) {
          const act = cards[i].querySelector('.ec-actions');
          if (!act) continue;
          const wrap = document.createElement('div');
          wrap.className = 'ec-move';
          wrap.innerHTML =
            '<button class="icon-btn" data-move="up" data-i="' + i + '" title="הזזה למעלה"' + (i === 0 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>' +
            '<button class="icon-btn" data-move="down" data-i="' + i + '" title="הזזה למטה"' + (i === cards.length - 1 ? ' disabled' : '') + '><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 5v14M19 12l-7 7-7-7"/></svg></button>';
          act.insertBefore(wrap, act.firstChild);
        }
        grid.querySelectorAll('[data-move]').forEach((b) => b.addEventListener('click', () => move(+b.dataset.i, b.dataset.move === 'up' ? -1 : 1)));
      }

      // מזיז פריט מקום אחד ואז ממספר מחדש 0..n-1 — כך גם נסגרים חורים בסדר הקיים
      async function move(i, delta) {
        const j = i + delta;
        if (j < 0 || j >= items.length) return;
        const arr = items.slice();
        const [moved] = arr.splice(i, 1);
        arr.splice(j, 0, moved);
        grid.querySelectorAll('[data-move]').forEach((b) => { b.disabled = true; });
        try {
          await Promise.all(arr.map((x, idx) => (x.order === idx ? null : fs.updateDoc(fs.doc(db, o.name, x.id), { order: idx }))).filter(Boolean));
        } catch (err) {
          alert('שגיאה בשינוי הסדר: ' + err.message);
          grid.querySelectorAll('[data-move]').forEach((b) => { b.disabled = false; });
        }
      }
    }
    function openModal(item) {
      const editing = !!item;
      $('modal-title').textContent = editing ? ('עריכת ' + o.labelSingular) : (o.labelSingular + ' חדש');
      $('modal-form').innerHTML = o.fields.map((f) => {
        const v = editing ? (item[f.k] || '') : '';
        const inp = f.t === 'textarea' ? `<textarea data-k="${f.k}">${esc(v)}</textarea>`
          : f.t === 'number' ? `<input type="number" step="1" data-k="${f.k}" data-num="1" value="${esc(v)}">`
          : `<input type="text" data-k="${f.k}" value="${esc(v)}">`;
        return `<div class="field"><label>${f.l}</label>${inp}${f.hint?`<div class="field-hint">${f.hint}</div>`:''}</div>`;
      }).join('');
      $('modal').hidden = false;
      $('modal-save').onclick = async () => {
        // שדות מספריים נשמרים כמספר — Firestore ממיין מספרים ומחרוזות בנפרד,
        // ו-order שנשמר כמחרוזת היה שובר את orderBy של הרשימה.
        const data = {}; $('modal-form').querySelectorAll('[data-k]').forEach((el) => {
          const raw = el.value.trim();
          data[el.dataset.k] = el.dataset.num ? (raw === '' ? 0 : Number(raw)) : raw;
        });
        $('modal-save').disabled = true;
        try {
          if (editing) await fs.updateDoc(fs.doc(db, o.name, item.id), data);
          // order: items.length הוא ברירת מחדל בלבד — אם האוסף חושף שדה סדר, מה שהוקלד גובר.
          else await fs.addDoc(fs.collection(db, o.name), { order: items.length, ...data });
          closeModal();
        } catch (err) { alert('שגיאה בשמירה: ' + err.message); }
        $('modal-save').disabled = false;
      };
    }
    $(o.addBtnId).addEventListener('click', () => openModal(null));

    // ייבוא/סנכרון מהאתר — מוסיף רק פריטים שחסרים (לפי מפתח), בלי כפילויות
    if (o.syncBtnId && $(o.syncBtnId)) {
      $(o.syncBtnId).addEventListener('click', async (e) => {
        const btn = e.currentTarget, orig = btn.textContent; btn.disabled = true; btn.textContent = 'מייבא…';
        try {
          const r = await fetch(o.seedPath, { cache: 'no-cache' });
          const data = await r.json(); const arr = (data && data[o.seedKey]) || [];
          const byKey = new Map(items.map((x) => [String(x[o.dedupKey] || '').trim(), x]));
          let added = 0, updated = 0;
          for (let i = 0; i < arr.length; i++) {
            const key = String(arr[i][o.dedupKey] || '').trim();
            const { id: _slug, ...rest } = arr[i];
            const existing = byKey.get(key);
            if (!existing) {
              await fs.addDoc(fs.collection(db, o.name), { ...rest, order: o.syncOrder ? i : items.length + added });
              added++;
              continue;
            }
            // פריט קיים: מיישרים רק את השדות שהקובץ באתר הוא מקור האמת שלהם
            // (למאמרים: נתיב התמונה + סדר התצוגה). שאר הטקסטים נשארים כפי שנערכו בדסק.
            const patch = {};
            for (const k of (o.syncFields || [])) {
              if (rest[k] !== undefined && String(existing[k] || '') !== String(rest[k])) patch[k] = rest[k];
            }
            if (o.syncOrder && existing.order !== i) patch.order = i;
            if (Object.keys(patch).length) { await fs.updateDoc(fs.doc(db, o.name, existing.id), patch); updated++; }
          }
          alert((added || updated)
            ? ('נוספו ' + added + ' פריטים חדשים, עודכנו ' + updated + ' קיימים (תמונה/סדר).')
            : 'הכל כבר מעודכן — אין מה לסנכרן.');
        } catch (err) { alert('שגיאה בייבוא: ' + err.message); }
        btn.disabled = false; btn.textContent = orig;
      });
    }
    return { listen };
  }

  const teamCol = contentCollection({
    name: 'team', gridId: 'team-grid-panel', addBtnId: 'add-team', syncBtnId: 'sync-team', dedupKey: 'role_he',
    labelSingular: 'איש צוות', labelPlural: 'אנשי צוות', seedPath: '/data/team.json', seedKey: 'team',
    fields: [
      { k: 'role_he', l: 'תפקיד (עברית)', t: 'text', hint: 'לדוגמה: שותף · ראש תחום נדל"ן' },
      { k: 'role_en', l: 'Role (English)', t: 'text' },
      { k: 'bio_he', l: 'ביו (עברית)', t: 'textarea' },
      { k: 'bio_en', l: 'Bio (English)', t: 'textarea' },
    ],
    card: (t) => `<div class="editor-card"><span class="ec-title">${esc(t.role_he || '(ללא תפקיד)')}</span>`+
      `<p style="font-size:var(--fs-sm);color:var(--color-charcoal-soft);margin:0">${esc((t.bio_he || '').slice(0, 110))}…</p>`+
      `<div class="ec-actions"><button class="crm-btn" style="width:auto;font-size:.85rem;padding:.5em 1em" data-edit="${t.id}">עריכה</button>`+
      `<button class="icon-btn danger" data-del="${t.id}" title="מחיקה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div></div>`,
  });

  const faqCol = contentCollection({
    name: 'faq', gridId: 'faq-grid-panel', addBtnId: 'add-faq', syncBtnId: 'sync-faq', dedupKey: 'question_he',
    labelSingular: 'שאלה', labelPlural: 'שאלות', seedPath: '/data/faq.json', seedKey: 'faq',
    fields: [
      { k: 'category_he', l: 'קטגוריה (עברית)', t: 'text', hint: 'לדוגמה: מימון ומשכנתאות' },
      { k: 'category_en', l: 'Category (English)', t: 'text' },
      { k: 'question_he', l: 'שאלה (עברית)', t: 'text' },
      { k: 'question_en', l: 'Question (English)', t: 'text' },
      { k: 'answer_he', l: 'תשובה (עברית)', t: 'textarea' },
      { k: 'answer_en', l: 'Answer (English)', t: 'textarea' },
    ],
    card: (f) => `<div class="editor-card"><span class="ec-cat">${esc(f.category_he || '')}</span>`+
      `<span class="ec-title" style="font-size:var(--fs-base)">${esc(f.question_he || '(ללא שאלה)')}</span>`+
      `<p style="font-size:var(--fs-sm);color:var(--color-charcoal-soft);margin:0">${esc((f.answer_he || '').slice(0, 90))}…</p>`+
      `<div class="ec-actions"><button class="crm-btn" style="width:auto;font-size:.85rem;padding:.5em 1em" data-edit="${f.id}">עריכה</button>`+
      `<button class="icon-btn danger" data-del="${f.id}" title="מחיקה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div></div>`,
  });

  const articlesCol = contentCollection({
    name: 'articles', gridId: 'articles-grid', addBtnId: 'add-article', syncBtnId: 'sync-articles', dedupKey: 'title_he',
    syncFields: ['image'], syncOrder: true, // הקובץ באתר קובע תמונה וסדר; טקסטים נערכים בדסק
    labelSingular: 'מאמר', labelPlural: 'מאמרים', seedPath: '/data/articles.json', seedKey: 'articles',
    fields: [
      { k: 'order', l: 'סדר תצוגה', t: 'number', hint: 'מספר קטן יותר = מופיע קודם. אפשר גם מספרים שליליים כדי להקפיץ מאמר לראש הרשימה.' },
      { k: 'title_he', l: 'כותרת (עברית)', t: 'text' },
      { k: 'title_en', l: 'Title (English)', t: 'text' },
      { k: 'category_he', l: 'קטגוריה (עברית)', t: 'text', hint: 'לדוגמה: מימון' },
      { k: 'category_en', l: 'Category (English)', t: 'text' },
      { k: 'date', l: 'תאריך', t: 'text', hint: 'לדוגמה: 15.04.2026' },
      { k: 'read_he', l: 'זמן קריאה (עברית)', t: 'text', hint: "לדוגמה: 5 דק' קריאה" },
      { k: 'read_en', l: 'Read time (English)', t: 'text', hint: 'e.g. 5 min read' },
      { k: 'image', l: 'נתיב תמונה', t: 'text', hint: '/assets/images/blog-xxx.jpg' },
      { k: 'excerpt_he', l: 'תקציר (עברית)', t: 'textarea' },
      { k: 'excerpt_en', l: 'Excerpt (English)', t: 'textarea' },
      { k: 'body_he', l: 'גוף המאמר (עברית)', t: 'textarea', hint: 'טקסט רגיל — שורה ריקה מפרידה בין פסקאות. אפשר גם HTML.' },
      { k: 'body_en', l: 'Article body (English)', t: 'textarea' },
    ],
    card: (a) => `<div class="editor-card">`+
      (a.image ? `<img class="ec-img" src="${esc(a.image)}" alt="" onerror="this.style.display='none'">` : '')+
      `<span class="ec-cat">${esc(a.category_he || '')} · ${esc(a.date || '')}</span>`+
      `<span class="ec-title" style="font-size:var(--fs-base)">${esc(a.title_he || '(ללא כותרת)')}</span>`+
      `<p style="font-size:var(--fs-sm);color:var(--color-charcoal-soft);margin:0">${esc((a.excerpt_he || '').slice(0, 90))}…</p>`+
      `<div class="ec-actions"><button class="crm-btn" style="width:auto;font-size:.85rem;padding:.5em 1em" data-edit="${a.id}">עריכה</button>`+
      `<button class="icon-btn danger" data-del="${a.id}" title="מחיקה"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div></div>`,
  });
}
