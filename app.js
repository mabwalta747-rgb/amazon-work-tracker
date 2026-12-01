/* Amazon Work Tracker — Arabic, local-first work log */
const RATE = 400;
const STATUSES = ['unknown', 'work', 'off', 'wl'];
const STATUS_LABELS = { unknown: 'غير محدد', work: 'شغل', off: 'إجازة', wl: 'Waiting List' };
const STORAGE_KEY = 'awt_v2_store';
const CONFIG_KEY = 'awt_v2_supabase_config';
const SESSION_KEY = 'awt_v2_session_hint';

export function dateKey(date) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  return d.toISOString().slice(0, 10);
}
export function parseDate(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}
export function addDays(key, amount) {
  const d = parseDate(key); d.setUTCDate(d.getUTCDate() + amount); return d.toISOString().slice(0, 10);
}
export function weekStartFor(key) {
  const d = parseDate(key);
  // Sunday = 0, all arithmetic is UTC to avoid local timezone drift.
  return addDays(key, -d.getUTCDay());
}
export function weekKeys(start) { return Array.from({ length: 7 }, (_, i) => addDays(start, i)); }
export function monthKey(key) { return key.slice(0, 7); }
export function monthLabel(key) {
  const [y, m] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('ar-EG', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, 1)));
}
export function money(value) { return new Intl.NumberFormat('ar-EG', { maximumFractionDigits: 0 }).format(value) + ' ج.م'; }
export function blankWeek(start) { return { week_start: start, days: {}, rate: RATE, updated_at: null, base_days: {}, base_updated_at: null, ahead: {} }; }
export function normalizeWeek(row) {
  const start = row.week_start;
  let days = {};
  if (Array.isArray(row.days)) {
    row.days.forEach((status, i) => { if (weekKeys(start)[i]) days[weekKeys(start)[i]] = STATUSES.includes(status) ? status : 'unknown'; });
  } else if (row.days && typeof row.days === 'object') {
    for (const key of weekKeys(start)) days[key] = STATUSES.includes(row.days[key]) ? row.days[key] : 'unknown';
  }
  const savedBase = row.base_days && typeof row.base_days === 'object' && !Array.isArray(row.base_days) ? row.base_days : days;
  return { ...blankWeek(start), ...row, days, rate: Number(row.rate) || RATE, base_days: { ...savedBase }, base_updated_at: row.base_updated_at || row.updated_at || null };
}
export function countWork(days) { return Object.values(days || {}).filter(v => v === 'work').length; }
export function weekPay(week) { return countWork(week.days) * (Number(week.rate) || RATE); }
export function summarizeMonth(weeks, month) {
  const result = { work: 0, off: 0, wl: 0, unknown: 0, pay: 0 };
  for (const week of Object.values(weeks || {})) {
    for (const day of weekKeys(week.week_start)) {
      if (monthKey(day) !== month) continue;
      const status = week.days?.[day] || 'unknown';
      const s = STATUSES.includes(status) ? status : 'unknown';
      result[s]++;
      if (s === 'work') result.pay += Number(week.rate) || RATE;
    }
  }
  return result;
}
export function mergeDays(base, local, remote) {
  const merged = {}; const conflicts = [];
  const keys = new Set([...Object.keys(base || {}), ...Object.keys(local || {}), ...Object.keys(remote || {})]);
  for (const key of keys) {
    const b = base?.[key] ?? 'unknown', l = local?.[key] ?? b, r = remote?.[key] ?? b;
    if (l === b) merged[key] = r;
    else if (r === b || l === r) merged[key] = l;
    else { merged[key] = r; conflicts.push({ date: key, local: l, remote: r }); }
  }
  return { merged, conflicts };
}
function safeParse(raw, fallback) { try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; } }
function todayKey() { return dateKey(new Date()); }

export function makeExportPayload(weeks, exportedAt = new Date().toISOString()) {
  return { app: 'Amazon Work Tracker', version: 2, exported_at: exportedAt, weeks };
}
export function validateImportPayload(parsed) {
  if (!parsed || parsed.app !== 'Amazon Work Tracker' || !parsed.weeks || typeof parsed.weeks !== 'object' || Array.isArray(parsed.weeks)) return { weeks: null, error: 'الملف غير صالح أو ليس نسخة احتياطية من التطبيق.' };
  const incoming = {};
  for (const [start, raw] of Object.entries(parsed.weeks)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || weekStartFor(start) !== start || !raw || typeof raw !== 'object') return { weeks: null, error: 'الملف يحتوي على أسبوع أو تاريخ غير صالح.' };
    if (!Array.isArray(raw.days) && (!raw.days || typeof raw.days !== 'object')) return { weeks: null, error: 'بيانات أيام الأسبوع غير صالحة.' };
    if (Array.isArray(raw.days) && (raw.days.length > 7 || raw.days.some(status => !STATUSES.includes(status)))) return { weeks: null, error: 'الملف يحتوي على حالة يوم غير صالحة.' };
    if (!Array.isArray(raw.days) && Object.entries(raw.days).some(([day,status]) => !weekKeys(start).includes(day) || !STATUSES.includes(status))) return { weeks: null, error: 'الملف يحتوي على حالة أو تاريخ غير صالح.' };
    incoming[start] = normalizeWeek({ ...raw, week_start: start });
  }
  return { weeks: incoming, error: null };
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

class WorkTracker {
  constructor() {
    this.userId = null; this.userEmail = null; this.weeks = {}; this.currentStart = weekStartFor(todayKey());
    this.client = null; this.syncBusy = false; this.pendingConflicts = []; this.syncQueues = new Map();
    this.loadLocal(); this.bind(); this.render(); this.initSupabase();
  }
  storageKey() { return `${STORAGE_KEY}:${this.userId || 'guest'}`; }
  loadLocal() {
    const saved = safeParse(localStorage.getItem(this.storageKey()), null);
    if (saved?.weeks) this.weeks = saved.weeks;
    else if (!this.userId) this.migrateLegacy();
  }
  migrateLegacy() {
    const old = safeParse(localStorage.getItem('awt_cloud_local_v1'), null);
    const records = Array.isArray(old) ? old : Array.isArray(old?.weeks) ? old.weeks : old?.weeks && typeof old.weeks === 'object' ? Object.values(old.weeks) : Object.values(old || {});
    for (const row of records) {
      if (!row?.week_start) continue;
      const normalized = normalizeWeek(row); this.weeks[row.week_start] = normalized;
    }
    if (Object.keys(this.weeks).length) this.saveLocal();
  }
  saveLocal() {
    localStorage.setItem(this.storageKey(), JSON.stringify({ weeks: this.weeks, saved_at: new Date().toISOString() }));
    this.setStatus('saved', 'اتحفظ على الجهاز');
  }
  ensureWeek(start) { return this.weeks[start] || blankWeek(start); }
  setStatus(kind, message) {
    const el = document.getElementById('sync-status'); if (!el) return;
    el.className = `status ${kind}`; el.textContent = message;
  }
  bind() {
    document.addEventListener('click', e => {
      const action = e.target.closest('[data-action]')?.dataset.action;
      if (!action) return;
      if (action === 'prev') this.moveWeek(-7);
      if (action === 'next') this.moveWeek(7);
      if (action === 'today') { this.currentStart = weekStartFor(todayKey()); this.render(); }
      if (action === 'month-prev') this.moveMonth(-1);
      if (action === 'month-next') this.moveMonth(1);
      if (action === 'settings') this.showModal('settings-modal');
      if (action === 'close-modal') this.hideModals();
      if (action === 'signin') this.signIn();
      if (action === 'signup') this.signUp();
      if (action === 'signout') this.signOut();
      if (action === 'sync') this.syncAll();
      if (action === 'export') this.exportData();
      if (action === 'import') document.getElementById('import-file').click();
      if (action === 'confirm-import') this.importData();
      if (action === 'reset-password') this.resetPassword();
      if (action === 'save-password') this.saveNewPassword();
      if (action === 'save-config') this.saveConfig();
      if (action === 'history-open') { this.currentStart = e.target.closest('[data-week]')?.dataset.week; this.render(); }
      if (action === 'resolve-local' || action === 'resolve-remote') this.resolveConflict(e.target.closest('[data-date]')?.dataset.date, action === 'resolve-local');
    });
    document.addEventListener('change', e => {
      if (e.target.matches('[data-day]')) this.changeDay(e.target.dataset.day, e.target.value);
      if (e.target.id === 'import-file') this.prepareImport(e.target.files?.[0]);
      if (e.target.id === 'month-picker') { this.month = e.target.value; this.renderMonth(); }
    });
    document.getElementById('month-picker').value = todayKey().slice(0, 7);
    document.getElementById('config-url').value = this.config()?.url || '';
    document.getElementById('config-key').value = this.config()?.key || '';
  }
  moveWeek(days) { this.currentStart = addDays(this.currentStart, days); this.render(); }
  moveMonth(amount) {
    const current = this.month || todayKey().slice(0, 7); const [y,m] = current.split('-').map(Number);
    const d = new Date(Date.UTC(y, m - 1 + amount, 1)); this.month = d.toISOString().slice(0, 7); document.getElementById('month-picker').value = this.month; this.renderMonth();
  }
  changeDay(date, status) {
    if (!STATUSES.includes(status)) return;
    const start = weekStartFor(date); const week = this.ensureWeek(start);
    if (!this.weeks[start]) this.weeks[start] = week;
    week.days[date] = status; week.updated_at = new Date().toISOString();
    this.saveLocal(); this.render();
    if (this.client && this.userId) this.syncWeek(start);
  }
  render() {
    const week = this.ensureWeek(this.currentStart); const keys = weekKeys(this.currentStart);
    document.getElementById('week-range').textContent = `${this.formatDate(keys[0])} — ${this.formatDate(keys[6])}`;
    document.getElementById('week-title').textContent = `أسبوع ${this.formatDate(keys[0])}`;
    document.getElementById('days-list').innerHTML = keys.map((day, i) => {
      const status = week.days[day] || 'unknown';
      return `<article class="day-row"><div class="day-date"><strong>${['الأحد','الإثنين','الثلاثاء','الأربعاء','الخميس','الجمعة','السبت'][i]}</strong><small>${this.formatDate(day)}</small></div><select aria-label="حالة ${this.formatDate(day)}" data-day="${day}" class="status-select s-${status}">${STATUSES.map(s => `<option value="${s}" ${s===status?'selected':''}>${STATUS_LABELS[s]}</option>`).join('')}</select></article>`;
    }).join('');
    document.getElementById('week-work-days').textContent = countWork(week.days);
    document.getElementById('week-pay').textContent = money(weekPay(week));
    const month = this.month || todayKey().slice(0, 7); const summary = summarizeMonth(this.weeks, month);
    document.getElementById('month-picker').value = month;
    document.getElementById('month-title').textContent = monthLabel(month);
    this.renderMonth(summary);
    const total = Object.values(this.weeks).reduce((sum, w) => sum + weekPay(w), 0);
    document.getElementById('all-time-pay').textContent = money(total);
    this.renderHistory(); this.renderAuth();
  }
  renderMonth(summary = summarizeMonth(this.weeks, this.month || todayKey().slice(0, 7))) {
    for (const s of STATUSES) document.getElementById(`month-${s}`).textContent = summary[s];
    document.getElementById('month-pay').textContent = money(summary.pay);
  }
  renderHistory() {
    const starts = Object.keys(this.weeks).sort().reverse();
    document.getElementById('history-list').innerHTML = starts.length ? starts.map(start => {
      const w = this.weeks[start]; return `<button class="history-item" data-action="history-open" data-week="${start}"><span>${this.formatDate(start)} — ${this.formatDate(addDays(start,6))}</span><strong>${money(weekPay(w))}</strong><small>${countWork(w.days)} يوم شغل</small></button>`;
    }).join('') : '<p class="muted">لسه مفيش أسابيع مسجلة. الأسبوع يظهر هنا بعد أول تعديل.</p>';
  }
  formatDate(key) { return new Intl.DateTimeFormat('ar-EG', { day:'numeric', month:'short', timeZone:'UTC' }).format(parseDate(key)); }
  renderAuth() {
    document.getElementById('auth-view').hidden = !!this.userId;
    document.getElementById('account-view').hidden = !this.userId;
    document.getElementById('account-email').textContent = this.userEmail || '';
  }
  showModal(id) { this.hideModals(); document.getElementById(id).hidden = false; }
  hideModals() { document.querySelectorAll('.modal').forEach(m => m.hidden = true); }
  config() {
    const current = safeParse(localStorage.getItem(CONFIG_KEY), null);
    if (current?.url && current?.key) return current;
    // Migrate the exact settings key used by the previous published version.
    const legacy = safeParse(localStorage.getItem('awt_supabase_cfg_v1'), null);
    if (legacy?.url && legacy?.key) { localStorage.setItem(CONFIG_KEY, JSON.stringify(legacy)); return legacy; }
    return {};
  }
  async initSupabase() {
    const cfg = this.config(); if (!cfg.url || !cfg.key || !window.supabase?.createClient) return;
    try {
      this.client = window.supabase.createClient(cfg.url, cfg.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
      const { data, error } = await this.client.auth.getSession(); if (error) throw error;
      if (data.session) await this.onSession(data.session);
      this.client.auth.onAuthStateChange((event, session) => {
        if (event === 'PASSWORD_RECOVERY') { this.showModal('settings-modal'); document.getElementById('recovery-box').hidden = false; }
        if (session) this.onSession(session); else if (this.userId) this.onSignedOut();
      });
    } catch (err) { this.setStatus('error', `تعذر الاتصال: ${err.message}`); }
  }
  async onSession(session) {
    const nextId = session.user.id;
    // Always load a clean account-scoped store; never silently carry guest/other-account data across login.
    const guestStore = safeParse(localStorage.getItem(`${STORAGE_KEY}:guest`), null);
    const accountStore = safeParse(localStorage.getItem(`${STORAGE_KEY}:${nextId}`), null);
    this.weeks = {}; this.userId = nextId; this.userEmail = session.user.email || '';
    this.loadLocal();
    const transferDecisionKey = `awt_v2_guest_transfer_decision:${nextId}`;
    if (!accountStore?.weeks && guestStore?.weeks && Object.keys(guestStore.weeks).length && !localStorage.getItem(transferDecisionKey)) {
      const transfer = confirm('وجدت سجلًا محليًا قديمًا على هذا الجهاز وغير مرتبط بحساب. هل هذه البيانات تخص الحساب الذي سجلت الدخول به وتريد نسخها إليه؟ ستظل النسخة المحلية الأصلية محفوظة.');
      localStorage.setItem(transferDecisionKey, transfer ? 'accepted' : 'declined');
      if (transfer) { this.weeks = JSON.parse(JSON.stringify(guestStore.weeks)); this.saveLocal(); }
    }
    this.render(); this.setStatus('saved', 'تم تسجيل الدخول — البيانات المحلية محفوظة');
    await this.syncAll();
  }
  onSignedOut() { this.userId = null; this.userEmail = null; this.weeks = {}; this.pendingConflicts = []; this.hideModals(); this.loadLocal(); this.render(); this.setStatus('saved', 'تم تسجيل الخروج'); }
  async signIn() {
    const email = document.getElementById('auth-email').value.trim(), password = document.getElementById('auth-password').value;
    if (!this.client) return this.authMessage('احفظ إعدادات Supabase أولًا.');
    const { error } = await this.client.auth.signInWithPassword({ email, password }); this.authMessage(error ? error.message : 'جاري تسجيل الدخول…');
  }
  async signUp() {
    const email = document.getElementById('auth-email').value.trim(), password = document.getElementById('auth-password').value;
    if (!this.client) return this.authMessage('احفظ إعدادات Supabase أولًا.');
    const { error } = await this.client.auth.signUp({ email, password }); this.authMessage(error ? error.message : 'تم إرسال رسالة تأكيد البريد إذا كان التأكيد مفعّلًا.');
  }
  async signOut() { if (this.client) await this.client.auth.signOut(); this.onSignedOut(); }
  async resetPassword() {
    if (!this.client) return this.authMessage('احفظ إعدادات Supabase أولًا.');
    const email = document.getElementById('auth-email').value.trim(); if (!email) return this.authMessage('اكتب البريد الإلكتروني أولًا.');
    const { error } = await this.client.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    this.authMessage(error ? error.message : 'لو البريد مسجل، هتوصلك رسالة استعادة كلمة المرور.');
  }
  async saveNewPassword() {
    const password = document.getElementById('new-password').value;
    if (password.length < 8) return alert('كلمة المرور لازم تكون 8 أحرف على الأقل.');
    const { error } = await this.client.auth.updateUser({ password });
    if (error) return alert(`تعذر تحديث كلمة المرور: ${error.message}`);
    document.getElementById('new-password').value = ''; document.getElementById('recovery-box').hidden = true;
    alert('تم تحديث كلمة المرور بنجاح.');
  }
  authMessage(msg) { document.getElementById('auth-message').textContent = msg; }
  saveConfig() {
    const url = document.getElementById('config-url').value.trim().replace(/\/$/, ''), key = document.getElementById('config-key').value.trim();
    if (url && !/^https:\/\/.+\.supabase\.co$/.test(url)) return alert('رابط Supabase غير صحيح.');
    if (url && !key) return alert('أدخل Publishable/Anon Key.');
    localStorage.setItem(CONFIG_KEY, JSON.stringify({ url, key })); this.client = null; this.userId = null; this.userEmail = null; this.weeks = {}; this.loadLocal();
    this.initSupabase().then(() => { this.hideModals(); this.render(); });
  }
  async syncAll() {
    if (!this.client || !this.userId || this.syncBusy) return;
    this.syncBusy = true; const ownerId = this.userId; this.setStatus('syncing', 'جاري فحص المزامنة…');
    try {
      const { data, error } = await this.client.from('work_weeks').select('week_start,days,ahead,rate,updated_at').eq('user_id', ownerId);
      if (error) throw error;
      if (this.userId !== ownerId) return;
      for (const row of data || []) {
        const remote = normalizeWeek(row); const local = this.weeks[row.week_start];
        if (!local) { this.weeks[row.week_start] = remote; continue; }
        const base = local.base_days || {};
        const merged = mergeDays(base, local.days, remote.days);
        if (merged.conflicts.length) {
          this.pendingConflicts.push(...merged.conflicts.map(c => ({...c, week_start: row.week_start})));
          continue;
        }
        local.days = merged.merged; local.base_days = { ...remote.days }; local.base_updated_at = remote.updated_at; local.updated_at = remote.updated_at;
      }
      this.saveLocal(); this.render();
      if (this.pendingConflicts.length) { this.renderConflicts(); this.showModal('conflict-modal'); this.setStatus('warning', 'فيه تعارض محتاج اختيارك؛ لم يتم رفعه.'); }
      else { this.setStatus('saved', 'تم استلام بيانات الحساب من Supabase'); }
    } catch (err) { this.setStatus('error', `المزامنة لم تكتمل: ${err.message}`); }
    finally { this.syncBusy = false; }
    if (this.client && this.userId === ownerId && !this.pendingConflicts.length) {
      const dirty = Object.values(this.weeks).filter(w => JSON.stringify(w.days) !== JSON.stringify(w.base_days || {})).map(w => w.week_start);
      for (const start of dirty) await this.syncWeek(start);
    }
  }
  async syncWeek(start) {
    if (!this.client || !this.userId) return;
    const previous = this.syncQueues.get(start) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => this.performSyncWeek(start));
    this.syncQueues.set(start, task);
    try { await task; } finally { if (this.syncQueues.get(start) === task) this.syncQueues.delete(start); }
  }
  async performSyncWeek(start) {
    // All writes use the transactional RPC; direct upsert could overwrite another device.
    const ownerId = this.userId; const week = this.weeks[start]; if (!week) return;
    const sentDays = { ...(week.days || {}) }; const baseDays = { ...(week.base_days || {}) };
    try {
      const { data, error } = await this.client.rpc('awt_sync_week_atomic', {
        p_week_start: start, p_base_days: baseDays, p_local_days: sentDays, p_rate: week.rate || RATE, p_ahead: week.ahead || {}
      });
      if (error) throw error;
      if (this.userId !== ownerId || this.weeks[start] !== week) return;
      const result = Array.isArray(data) ? data[0] : data;
      if (result?.conflicts?.length) {
        this.pendingConflicts.push(...result.conflicts.map(c => ({...c, week_start:start}))); this.renderConflicts(); this.showModal('conflict-modal');
        this.setStatus('warning', 'فيه يوم اتعدل على جهاز تاني؛ اختار النسخة الصحيحة.'); return;
      }
      if (result?.days) {
        const afterSend = mergeDays(sentDays, week.days || {}, result.days);
        week.days = afterSend.merged; week.base_days = { ...result.days }; week.updated_at = result.updated_at || new Date().toISOString(); week.base_updated_at = week.updated_at;
        if (afterSend.conflicts.length) this.pendingConflicts.push(...afterSend.conflicts.map(c => ({...c, week_start:start})));
        this.saveLocal(); this.render();
        if (afterSend.conflicts.length) { this.renderConflicts(); this.showModal('conflict-modal'); this.setStatus('warning', 'فيه تعديل اتغير أثناء المزامنة؛ راجع التعارض.'); }
        else this.setStatus('synced', 'تمت المزامنة مع Supabase');
      } else { this.setStatus('warning', 'الاستجابة غير متوقعة؛ البيانات المحلية محفوظة.'); }
    } catch (err) { this.setStatus('warning', `محفوظ محليًا؛ تعذرت المزامنة: ${err.message}`); }
  }
  renderConflicts() {
    document.getElementById('conflict-list').innerHTML = this.pendingConflicts.map(c => `<div class="conflict-row" data-date="${c.date}"><strong>${this.formatDate(c.date)}</strong><span>على جهازك: ${STATUS_LABELS[c.local] || c.local}</span><span>على السحابة: ${STATUS_LABELS[c.remote] || c.remote}</span><div><button data-action="resolve-local" class="btn">اعتماد جهازي</button><button data-action="resolve-remote" class="btn secondary">اعتماد السحابة</button></div></div>`).join('');
  }
  resolveConflict(date, chooseLocal) {
    const c = this.pendingConflicts.find(x => x.date === date); if (!c) return;
    const week = this.weeks[c.week_start]; if (week) { week.days[date] = chooseLocal ? c.local : c.remote; week.base_days[date] = c.remote; week.updated_at = new Date().toISOString(); }
    this.pendingConflicts = this.pendingConflicts.filter(x => x.date !== date); this.saveLocal(); this.render();
    if (this.pendingConflicts.length) this.renderConflicts(); else { this.hideModals(); this.syncWeek(c.week_start); }
  }
  exportData() {
    const payload = makeExportPayload(this.weeks);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {type:'application/json'}); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `amazon-work-tracker-${todayKey()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  prepareImport(file) {
    if (!file) return;
    const reader = new FileReader(); reader.onload = () => {
      const parsed = safeParse(reader.result, null);
      const checked = validateImportPayload(parsed);
      if (checked.error) return this.importMessage(checked.error);
      const incoming = checked.weeks;
      this.preparedImport = incoming; document.getElementById('import-preview').textContent = `تم التحقق من ${Object.keys(incoming).length} أسبوع. سيتم الدمج دون حذف الأسابيع الحالية، وأي تعارض سيظل محفوظًا.`;
      document.getElementById('confirm-import').hidden = false; this.showModal('import-modal');
    }; reader.readAsText(file);
  }
  importMessage(msg) { document.getElementById('import-preview').textContent = msg; document.getElementById('confirm-import').hidden = true; this.showModal('import-modal'); }
  importData() {
    if (!this.preparedImport) return;
    // Keep a restorable backup before changing anything.
    const backup = new Blob([JSON.stringify(makeExportPayload(this.weeks), null, 2)], {type:'application/json'});
    const a = document.createElement('a'); a.href = URL.createObjectURL(backup); a.download = `awt-before-import-${todayKey()}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    const conflicts = [];
    for (const [start, incoming] of Object.entries(this.preparedImport)) {
      const current = this.weeks[start]; if (!current) { this.weeks[start] = incoming; continue; }
      const merged = mergeDays(current.base_days || current.days, incoming.days, current.days);
      if (merged.conflicts.length) conflicts.push(...merged.conflicts.map(c => ({...c, week_start:start})));
      current.days = merged.merged;
    }
    this.pendingConflicts.push(...conflicts); this.preparedImport = null; this.saveLocal(); this.render(); this.importMessage('تم الدمج. النسخة الاحتياطية نزلت قبل التعديل.');
    if (this.pendingConflicts.length) { this.renderConflicts(); this.showModal('conflict-modal'); }
    else if (this.client && this.userId) this.syncAll();
  }
}

export function runCoreTests() {
  const tests = [];
  const test = (name, fn) => { try { fn(); tests.push({name, pass:true}); } catch (e) { tests.push({name, pass:false, error:e.message}); } };
  const eq = (a,b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} !== ${JSON.stringify(b)}`); };
  test('الأسبوع يبدأ الأحد', () => eq(weekStartFor('2026-12-02'), '2026-11-29'));
  test('الأسبوع سبعة أيام صحيحة', () => eq(weekKeys('2026-11-29'), ['2026-11-29','2026-11-30','2026-12-01','2026-12-02','2026-12-03','2026-12-04','2026-12-05']));
  test('الانتقال بين الشهور يحافظ على اليوم', () => eq(addDays('2026-12-31', 1), '2027-01-01'));
  test('حساب أجر أيام الشغل فقط', () => eq(weekPay({days:{a:'work',b:'off',c:'wl',d:'unknown'},rate:400}), 400));
  test('الملخص الشهري يحسب أيام الأسبوع العابرة للشهر', () => { const s=summarizeMonth({'2026-11-29':{week_start:'2026-11-29',rate:400,days:{'2026-11-29':'work','2026-11-30':'off','2026-12-01':'work'}}},'2026-12'); eq(s.work,1); eq(s.pay,400); });
  test('دمج تعديلين في يومين مختلفين', () => { const m=mergeDays({a:'unknown',b:'unknown'},{a:'work',b:'unknown'},{a:'unknown',b:'off'}); eq(m.merged,{a:'work',b:'off'}); eq(m.conflicts.length,0); });
  test('اكتشاف تعديل متعارض لنفس اليوم', () => { const m=mergeDays({a:'unknown'},{a:'work'},{a:'off'}); eq(m.conflicts.length,1); });
  test('لا يحسب Unknown كإجازة أو شغل', () => { const s=summarizeMonth({'2026-12-06':{week_start:'2026-12-06',rate:400,days:{'2026-12-06':'unknown'}}},'2026-12'); eq([s.work,s.off,s.unknown,s.pay],[0,0,7,0]); });
  test('تطبيع بيانات الأيام القديمة كمصفوفة', () => { const w=normalizeWeek({week_start:'2026-11-29',days:['work','off','wl']}); eq(w.days['2026-11-29'],'work'); eq(w.days['2026-11-30'],'off'); eq(w.days['2026-12-01'],'wl'); });
  test('الحفاظ على خط الأساس المحلي غير المزامن', () => { const w=normalizeWeek({week_start:'2026-11-29',days:{'2026-11-29':'work'},base_days:{'2026-11-29':'unknown'},updated_at:'2026-12-01T00:00:00Z'}); eq(w.base_days['2026-11-29'],'unknown'); });
  test('تصدير ثم التحقق من نسخة JSON', () => { const payload=makeExportPayload({'2026-11-29':{week_start:'2026-11-29',rate:400,days:{'2026-11-29':'work'}}},'2026-12-02T00:00:00.000Z'); const checked=validateImportPayload(JSON.parse(JSON.stringify(payload))); if(checked.error) throw new Error(checked.error); eq(checked.weeks['2026-11-29'].days['2026-11-29'],'work'); });
  test('رفض ملف استيراد غير موثوق', () => { const checked=validateImportPayload({app:'not-this-app',weeks:{}}); if(!checked.error || checked.weeks !== null) throw new Error('لم يتم رفض الملف'); });
  return tests;
}

if (typeof document !== 'undefined' && document.getElementById('app')) new WorkTracker();
