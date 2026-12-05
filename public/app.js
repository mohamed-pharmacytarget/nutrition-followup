// متابعة التغذية — واجهة التطبيق (عربي RTL)
// كل البيانات من الـ API على الخادم. لا توجد باسوردات في هذا الملف إطلاقًا.
const $ = (s, el) => (el || document).querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n, d = 1) => (n === null || n === undefined || isNaN(n)) ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: d });
const todayStr = () => new Date().toISOString().slice(0, 10);

let user = null, diets = [], tab = 'friday', clientId = null;

async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'حدث خطأ');
  return data;
}

const CONDITION_LABELS = { diabetes: 'سكري', hypertension: 'ضغط مرتفع', kidney: 'كلى', ibs: 'قولون عصبي', heart: 'قلب', cholesterol: 'كوليسترول', celiac: 'سيلياك' };
const GOAL_LABELS = { lose: 'نزول وزن', maintain: 'ثبات الوزن', gain: 'زيادة وزن' };
const ACT_LABELS = { low: 'قليل', moderate: 'متوسط', high: 'عالٍ' };
const VERDICT_BADGE = { progressing: ['green', 'بيتقدم'], plateau: ['yellow', 'ثابت'], regressing: ['red', 'بيتراجع'], too_fast: ['red', 'أسرع من الآمن'], no_data: ['grey', 'لا توجد متابعات'] };
function verdictBadge(v) { const [cls, label] = VERDICT_BADGE[v] || ['grey', v]; return `<span class="badge ${cls}">${label}</span>`; }
function dietName(id) { const d = diets.find(x => x.id === id); return d ? d.name : (id || '—'); }
function dietById(id) { return diets.find(x => x.id === id) || null; }
function dietExplainHtml(d) {
  if (!d) return '';
  return `<div class="diet-explain">
    <p><b>المبدأ:</b> ${esc(d.principle)}</p>
    <p><b>المسموح:</b> ${esc(d.allowed)}</p>
    <p><b>الممنوع:</b> ${esc(d.forbidden)}</p>
    <p><b>ينفع لمين:</b> ${esc(d.forWhom)}</p>
    <p><b>احذر:</b> ${esc(d.avoid)}</p>
  </div>`;
}
function printSheet(which) {
  document.body.dataset.printTarget = which;
  window.print();
  setTimeout(() => { delete document.body.dataset.printTarget; }, 500);
}

// ---------- Meal plans (خطة وجبات اليوم) ----------
// Menus are written for an ~1800 kcal reference day and scaled to the client's
// own daily target, so the printed sheet always matches their calories.
const MEAL_BASE = 1800;
const MEAL_LABELS = { breakfast: 'الفطار', lunch: 'الغدا', dinner: 'العشا', snack: 'سناك' };
const MEAL_ORDER = ['breakfast', 'lunch', 'dinner', 'snack'];
const COUNTABLE_UNITS = ['بيضة', 'قطعة', 'حبة', 'شريحة', 'علبة'];
function formatQty(q, u) {
  if (!q || q <= 0) return '—';
  if (COUNTABLE_UNITS.includes(u)) return `${Math.max(1, Math.round(q))}`;
  const r = Math.round(q * 2) / 2;
  if (r <= 0) return '—';
  const whole = Math.floor(r);
  if (r - whole === 0.5) return whole === 0 ? 'نصف' : `${whole} ونصف`;
  return `${whole}`;
}
function mealPlanHtml(diet, targetCal) {
  if (!diet) return '<p class="muted">لم يتم تحديد نظام بعد.</p>';
  const menus = diet.menus || null;
  if (!menus) return '<p class="muted">لا توجد خطة وجبات لهذا النظام بعد.</p>';
  const target = targetCal && targetCal > 0 ? targetCal : MEAL_BASE;
  const isReference = !(targetCal && targetCal > 0);
  const f = target / MEAL_BASE;
  let html = isReference ? '<p class="warn">الكميات على أساس يوم 1800 سعرة — كمّل بيانات العميل عشان تتظبط على هدفه.</p>' : '';
  for (const m of MEAL_ORDER) {
    const items = (menus[m] || []).map(it => ({ ...it, q: Math.round(it.q * f * 4) / 4 }));
    if (!items.length) continue;
    const kcal = Math.round(items.reduce((s, it) => s + it.q * it.k, 0) / 10) * 10;
    html += `<h3>${MEAL_LABELS[m]} — ≈ ${fmt(kcal, 0)} سعرة</h3><ul>${items.map(it => `<li>${formatQty(it.q, it.u)} ${esc(it.u)} ${esc(it.n)}</li>`).join('')}</ul>`;
  }
  if (menus.fasting && menus.fasting.length) {
    const fkcal = Math.round(menus.fasting.reduce((s, it) => s + it.q * it.k, 0) / 10) * 10;
    html += `<h3>يوم الصيام (يومان في الأسبوع) — ≈ ${fmt(fkcal, 0)} سعرة</h3><ul>${menus.fasting.map(it => `<li>${formatQty(it.q, it.u)} ${esc(it.u)} ${esc(it.n)}</li>`).join('')}</ul>`;
  }
  if (diet.tip) html += `<p class="muted">💡 ${esc(diet.tip)}</p>`;
  return html;
}

// ---------- Login ----------
$('#login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  $('#login-error').textContent = '';
  try {
    const data = await api('/api/login', { method: 'POST', body: JSON.stringify({ username: $('#username').value.trim(), password: $('#password').value }) });
    user = data.user;
    await enterApp();
  } catch (err) { $('#login-error').textContent = err.message; }
});
$('#logout-btn').addEventListener('click', async () => { await api('/api/logout', { method: 'POST' }); location.reload(); });

async function enterApp() {
  $('#login-card').hidden = true;
  $('#dashboard').hidden = false;
  $('#who').textContent = user.name + ' (' + user.username + ')';
  diets = await api('/api/diets');
  renderTabs();
  await showTab(tab);
}

function renderTabs() {
  const tabs = [['friday', '🗓️ لوحة الجمعة'], ['clients', '👥 العملاء'], ['diets', '📚 مكتبة الأنظمة'], ['settings', '⚙️ الإعدادات']];
  $('#tabs').innerHTML = tabs.map(([id, label]) =>
    `<button data-tab="${id}" class="${id === tab ? 'active' : ''}">${label}</button>`).join('');
  $('#tabs').querySelectorAll('button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
}

async function showTab(id) {
  tab = id; clientId = null;
  renderTabs();
  const view = $('#view');
  view.innerHTML = '<div class="card"><p class="muted">جاري التحميل...</p></div>';
  try {
    if (id === 'friday') view.innerHTML = await renderFriday();
    else if (id === 'clients') view.innerHTML = await renderClients();
    else if (id === 'diets') view.innerHTML = renderDiets();
    else if (id === 'settings') view.innerHTML = renderSettings();
    bindView();
  } catch (err) { view.innerHTML = `<div class="card"><p class="error">${esc(err.message)}</p></div>`; }
}

function bindView() {
  const view = $('#view');
  view.querySelectorAll('[data-action]').forEach(el => {
    el.addEventListener('click', async () => {
      const a = el.dataset.action;
      try {
        if (a === 'open-client') { clientId = el.dataset.id; view.innerHTML = await renderClient(clientId); bindView(); }
        else if (a === 'back-clients') { await showTab('clients'); }
        else if (a === 'print-sheet') { printSheet('weekly'); }
        else if (a === 'print-diet') { printSheet('diet'); }
        else if (a === 'accept-rec') { await acceptRecommendation(el); }
        else if (a === 'apply-rec') { await applyRecommendation(el); }
        else if (a === 'delete-client') { if (confirm('حذف العميل نهائيًا؟')) { await api('/api/clients/' + el.dataset.id, { method: 'DELETE' }); await showTab('clients'); } }
        else if (a === 'delete-checkin') { if (confirm('حذف هذه المتابعة؟')) { await api('/api/checkins/' + el.dataset.id, { method: 'DELETE' }); view.innerHTML = await renderClient(clientId); bindView(); } }
      } catch (err) { alert(err.message); }
    });
  });
  const addForm = $('#add-client-form');
  if (addForm) addForm.addEventListener('submit', async (e) => { e.preventDefault(); await submitClientForm(addForm); });
  const editForm = $('#edit-client-form');
  if (editForm) editForm.addEventListener('submit', async (e) => { e.preventDefault(); await submitClientForm(editForm, clientId); });
  const checkinForm = $('#checkin-form');
  if (checkinForm) checkinForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = {
        date: $('#ci-date').value, weight_kg: Number($('#ci-weight').value),
        waist_cm: $('#ci-waist').value ? Number($('#ci-waist').value) : null,
        adherence: Number($('#ci-adherence').value) || 0,
        sleep_hours: $('#ci-sleep').value ? Number($('#ci-sleep').value) : null,
        notes: $('#ci-notes').value,
      };
      const r = await api('/api/clients/' + clientId + '/checkins', { method: 'POST', body: JSON.stringify(body) });
      view.innerHTML = await renderClient(clientId); bindView();
      alert('تم تسجيل المتابعة — ' + (r.analysis.verdict_label || ''));
    } catch (err) { alert(err.message); }
  });
  const adjForm = $('#adjust-form');
  if (adjForm) adjForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const body = { calorie_delta: Number($('#adj-delta').value) || 0, diet_id: $('#adj-diet').value || undefined, note: $('#adj-note').value };
      const r = await api('/api/clients/' + clientId + '/apply-adjustment', { method: 'POST', body: JSON.stringify(body) });
      view.innerHTML = await renderClient(clientId); bindView();
      alert('تم تطبيق التعديل — السعرات الجديدة: ' + fmt(r.client.calories, 0));
    } catch (err) { alert(err.message); }
  });
  const pwForm = $('#change-password-form');
  if (pwForm) pwForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('/api/users/change-password', { method: 'POST', body: JSON.stringify({ currentPassword: $('#pw-current').value, newPassword: $('#pw-new').value }) });
      alert('تم تغيير الباسورد');
      pwForm.reset();
    } catch (err) { alert(err.message); }
  });
}

async function acceptRecommendation(el) {
  const dietId = el.dataset.diet;
  const suggested = Number(el.dataset.calories) || 0;
  if (!suggested) { alert('أدخل السن والوزن والطول للعميل الأول عشان نحسب سعراته'); return; }
  // No preliminary GET: on Vercel a read can hit a stale instance and 404 right
  // after the client was added. Send absolute calories; the server force-syncs.
  await api('/api/clients/' + clientId + '/apply-adjustment', {
    method: 'POST',
    body: JSON.stringify({ diet_id: dietId, calories: suggested, note: 'قبول ترشيح النظام التلقائي' }),
  });
  const view = $('#view');
  view.innerHTML = await renderClient(clientId); bindView();
  alert('تم قبول الترشيح — النظام: ' + dietName(dietId));
}

async function applyRecommendation(el) {
  const delta = Number(el.dataset.delta) || 0;
  await api('/api/clients/' + clientId + '/apply-adjustment', {
    method: 'POST',
    body: JSON.stringify({ calorie_delta: delta, note: el.dataset.note || 'تطبيق توصية التحليل' }),
  });
  const view = $('#view');
  view.innerHTML = await renderClient(clientId); bindView();
  alert('تم تطبيق التعديل');
}

function conditionsCheckboxes(selected) {
  return Object.entries(CONDITION_LABELS).map(([k, label]) =>
    `<label><input type="checkbox" name="conditions" value="${k}" ${selected.includes(k) ? 'checked' : ''}> ${label}</label>`).join('');
}
function clientFormFields(c = {}) {
  const conds = c.conditions || [];
  return `
  <div class="form-row">
    <label>الاسم * <input name="name" value="${esc(c.name || '')}" required></label>
    <label>التليفون <input name="phone" value="${esc(c.phone || '')}" dir="ltr"></label>
  </div>
  <div class="form-row">
    <label>السن <input name="age" type="number" min="1" max="120" value="${c.age ?? ''}"></label>
    <label>النوع <select name="sex"><option value="male" ${c.sex !== 'female' ? 'selected' : ''}>ذكر</option><option value="female" ${c.sex === 'female' ? 'selected' : ''}>أنثى</option></select></label>
  </div>
  <div class="form-row">
    <label>الطول (سم) <input name="height_cm" type="number" step="0.1" value="${c.height_cm ?? ''}"></label>
    <label>الوزن (كجم) <input name="weight_kg" type="number" step="0.1" value="${c.weight_kg ?? ''}"></label>
  </div>
  <div class="form-row">
    <label>الوزن المستهدف (كجم) <input name="target_weight_kg" type="number" step="0.1" value="${c.target_weight_kg ?? ''}"></label>
    <label>محيط الخصر (سم) <input name="waist_cm" type="number" step="0.1" value="${c.waist_cm ?? ''}"></label>
  </div>
  <label>الأمراض المصاحبة</label>
  <div class="checks">${conditionsCheckboxes(conds)}</div>
  <div class="form-row">
    <label>الأدوية <input name="medications" value="${esc(c.medications || '')}"></label>
    <label>الحساسية <input name="allergies" value="${esc(c.allergies || '')}"></label>
  </div>
  <div class="form-row">
    <label>الهدف <select name="goal">
      <option value="lose" ${c.goal !== 'maintain' && c.goal !== 'gain' ? 'selected' : ''}>نزول وزن</option>
      <option value="maintain" ${c.goal === 'maintain' ? 'selected' : ''}>ثبات الوزن</option>
      <option value="gain" ${c.goal === 'gain' ? 'selected' : ''}>زيادة وزن</option>
    </select></label>
    <label>مستوى النشاط <select name="activity">
      <option value="low" ${c.activity !== 'moderate' && c.activity !== 'high' ? 'selected' : ''}>قليل</option>
      <option value="moderate" ${c.activity === 'moderate' ? 'selected' : ''}>متوسط</option>
      <option value="high" ${c.activity === 'high' ? 'selected' : ''}>عالٍ</option>
    </select></label>
  </div>
  <label>ملاحظات <textarea name="notes" rows="2">${esc(c.notes || '')}</textarea></label>`;
}

async function submitClientForm(form, id) {
  const fd = new FormData(form);
  const body = {
    name: fd.get('name'), phone: fd.get('phone'),
    age: fd.get('age') ? Number(fd.get('age')) : null,
    sex: fd.get('sex'),
    height_cm: fd.get('height_cm') ? Number(fd.get('height_cm')) : null,
    weight_kg: fd.get('weight_kg') ? Number(fd.get('weight_kg')) : null,
    target_weight_kg: fd.get('target_weight_kg') ? Number(fd.get('target_weight_kg')) : null,
    waist_cm: fd.get('waist_cm') ? Number(fd.get('waist_cm')) : null,
    conditions: fd.getAll('conditions'),
    medications: fd.get('medications'), allergies: fd.get('allergies'),
    goal: fd.get('goal'), activity: fd.get('activity'), notes: fd.get('notes'),
  };
  try {
    if (id) {
      const r = await api('/api/clients/' + id, { method: 'PUT', body: JSON.stringify(body) });
      const view = $('#view');
      view.innerHTML = await renderClient(id); bindView();
      alert('تم حفظ التعديلات' + (r.recommendation ? ' — الترشيح الحالي: ' + r.recommendation.diet_name : ''));
    } else {
      const r = await api('/api/clients', { method: 'POST', body: JSON.stringify(body) });
      clientId = r.id;
      const view = $('#view');
      view.innerHTML = await renderClient(r.id); bindView();
      alert('تمت إضافة العميل — الترشيح التلقائي: ' + (r.recommendation ? r.recommendation.diet_name : '—'));
    }
  } catch (err) { alert(err.message); }
}

// ---------- Friday board ----------
async function renderFriday() {
  const f = await api('/api/friday');
  const due = f.clients.filter(c => c.due);
  const rows = (list) => list.map(c => `<tr>
    <td><a href="#" data-action="open-client" data-id="${c.id}">${esc(c.name)}</a></td>
    <td dir="ltr">${esc(c.phone || '—')}</td>
    <td>${esc(c.diet_name)}</td>
    <td>${c.last_checkin || 'لا توجد متابعات'}</td>
    <td>${verdictBadge(c.analysis.verdict)}</td>
    <td>${esc(c.analysis.verdict_label || '')}</td>
  </tr>`).join('');
  return `
  <div class="card">
    <h2>🗓️ لوحة الجمعة — ${esc(f.next_friday)}</h2>
    <div class="grid">
      <div class="stat"><b>${f.total}</b>عميل نشط</div>
      <div class="stat"><b>${f.due_count}</b>مستحق للمتابعة</div>
      <div class="stat"><b>${f.progressing}</b>بيتقدم</div>
      <div class="stat"><b>${f.plateau}</b>ثابت</div>
      <div class="stat"><b>${f.regressing}</b>بيتراجع</div>
    </div>
  </div>
  <div class="card">
    <h2>المستحقون للمتابعة يوم الجمعة (${due.length})</h2>
    ${due.length ? `<table><thead><tr><th>العميل</th><th>التليفون</th><th>النظام</th><th>آخر متابعة</th><th>الحالة</th><th>الحكم</th></tr></thead><tbody>${rows(due)}</tbody></table>`
      : '<p class="good">لا يوجد عملاء مستحقون — كل العملاء تمت متابعتهم خلال آخر 7 أيام.</p>'}
  </div>
  <div class="card">
    <h2>كل العملاء (${f.clients.length})</h2>
    ${f.clients.length ? `<table><thead><tr><th>العميل</th><th>التليفون</th><th>النظام</th><th>آخر متابعة</th><th>الحالة</th><th>الحكم</th></tr></thead><tbody>${rows(f.clients)}</tbody></table>`
      : '<p class="muted">لا يوجد عملاء بعد — أضف أول عميل من تبويب العملاء.</p>'}
  </div>`;
}

// ---------- Clients list ----------
async function renderClients() {
  const clients = await api('/api/clients');
  const rows = clients.map(c => `<tr>
    <td><a href="#" data-action="open-client" data-id="${c.id}">${esc(c.name)}</a></td>
    <td dir="ltr">${esc(c.phone || '—')}</td>
    <td>${c.age ?? '—'}</td>
    <td>${fmt(c.bmi)}</td>
    <td>${esc(GOAL_LABELS[c.goal] || c.goal)}</td>
    <td>${esc(dietName(c.diet_id))}</td>
    <td>${verdictBadge(c.analysis.verdict)}</td>
  </tr>`).join('');
  return `
  <div class="card">
    <h2>👥 العملاء (${clients.length})</h2>
    ${clients.length ? `<table><thead><tr><th>الاسم</th><th>التليفون</th><th>السن</th><th>BMI</th><th>الهدف</th><th>النظام</th><th>الحالة</th></tr></thead><tbody>${rows}</tbody></table>`
      : '<p class="muted">لا يوجد عملاء بعد.</p>'}
  </div>
  <div class="card">
    <h2>إضافة عميل جديد</h2>
    <p class="muted small">أول ما تدخل البيانات، التطبيق يحسب الـ BMI ويرشح أنسب نظام غذائي تلقائيًا.</p>
    <form id="add-client-form">${clientFormFields()}<button type="submit">إضافة العميل</button></form>
  </div>`;
}

// ---------- Client detail ----------
async function renderClient(id) {
  const d = await api('/api/clients/' + id);
  const c = d.client, rec = d.recommendation, an = d.analysis;
  const checkins = d.checkins;
  const last = checkins[checkins.length - 1];
  const prev = checkins[checkins.length - 2];
  const calRec = an.recommendations.find(r => r.type === 'calories');
  const condLabels = (c.conditions || []).map(k => CONDITION_LABELS[k] || k).join('، ') || 'لا يوجد';
  const planRows = d.plans.map(p => `<tr><td>v${p.version}</td><td>${esc(dietName(p.diet_id))}</td><td>${fmt(p.calories, 0)}</td><td>${esc(p.note || '')}</td><td>${esc(p.created_at.slice(0, 10))}</td><td>${p.active ? 'الحالية' : ''}</td></tr>`).join('');
  const checkinRows = [...checkins].reverse().map(x => `<tr>
    <td>${esc(x.date)}</td><td>${fmt(x.weight_kg)}</td><td>${fmt(x.waist_cm)}</td>
    <td>${fmt(x.adherence, 0)}%</td><td>${fmt(x.sleep_hours)}</td><td>${esc(x.notes || '')}</td>
    <td><button class="secondary" data-action="delete-checkin" data-id="${x.id}">حذف</button></td>
  </tr>`).join('');
  return `
  <div class="card">
    <button class="secondary" data-action="back-clients">← كل العملاء</button>
    <h2>${esc(c.name)} ${verdictBadge(an.verdict)}</h2>
    <div class="grid">
      <div class="stat"><b>${fmt(an.last_weight)}</b>الوزن الحالي (كجم)</div>
      <div class="stat"><b>${fmt(an.total_change)}</b>التغير الكلي (كجم)</div>
      <div class="stat"><b>${fmt(an.weekly_rate)}</b>المعدل الأسبوعي (كجم)</div>
      <div class="stat"><b>${fmt(an.bmi)}</b>BMI</div>
      <div class="stat"><b>${fmt(c.calories, 0)}</b>السعرات اليومية</div>
      <div class="stat"><b>${fmt(an.adherence, 0)}%</b>الالتزام</div>
    </div>
    <p class="muted">${esc(an.verdict_label)}</p>
  </div>

  <div class="card">
    <h2>🤖 الترشيح التلقائي للنظام الغذائي</h2>
    <div class="rec">
      <b>الأنسب: ${esc(rec.diet_name)}</b>
      <p>${esc(rec.reason)}</p>
      ${rec.warning ? `<p class="warn">${esc(rec.warning)}</p>` : ''}
      <p class="muted">السعرات المقترحة: <b>${fmt(rec.suggested_calories, 0)}</b> سعرة/يوم — النظام الحالي: ${esc(dietName(c.diet_id))}</p>
      ${rec.alternatives.length ? `<p class="muted">بدائل مناسبة: ${rec.alternatives.map(a => esc(a.name)).join('، ')}</p>` : ''}
      <h3>شرح النظام</h3>
      ${dietExplainHtml(dietById(rec.diet_id))}
      ${rec.suggested_calories
        ? `<button data-action="accept-rec" data-diet="${rec.diet_id}" data-calories="${rec.suggested_calories}">قبول الترشيح</button>`
        : '<p class="warn">عشان تحفظ الترشيح: أدخل السن والوزن والطول للعميل الأول من «تعديل بيانات العميل».</p>'}
      <label style="display:inline-block;margin-right:10px">أو اختر نظامًا آخر:
        <select id="manual-diet" style="width:auto;display:inline-block">
          ${diets.map(x => `<option value="${x.id}" ${x.id === c.diet_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}
        </select>
      </label>
      <button class="secondary" onclick="document.querySelector('#manual-diet').value && (async()=>{const v=document.querySelector('#manual-diet').value;await api('/api/clients/${c.id}/apply-adjustment',{method:'POST',body:JSON.stringify({diet_id:v,calorie_delta:0,note:'اختيار نظام يدوي'})});location.reload();})()">حفظ النظام المختار</button>
    </div>
  </div>

  <div class="card">
    <h2>📊 التحليل والتوصية</h2>
    ${an.recommendations.length ? an.recommendations.map(r => `
      <div class="${r.type === 'calories' ? 'rec' : 'warn'}">
        <p>${esc(r.text)}</p>
        ${r.type === 'calories' ? `<button data-action="apply-rec" data-delta="${r.calorie_delta}" data-note="${esc(r.text)}">تطبيق التعديل (${r.calorie_delta > 0 ? '+' : ''}${r.calorie_delta} سعرة)</button>` : ''}
      </div>`).join('') : '<p class="good">لا توجد توصيات إضافية — الوضع مستقر.</p>'}
    <h3>تعديل يدوي للخطة</h3>
    <form id="adjust-form">
      <div class="form-row">
        <label>تغيير السعرات (مثال: -200 أو +200) <input id="adj-delta" type="number" step="50" value="${calRec ? calRec.calorie_delta : 0}"></label>
        <label>النظام <select id="adj-diet"><option value="">بدون تغيير</option>${diets.map(x => `<option value="${x.id}" ${x.id === c.diet_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
      </div>
      <label>ملاحظة التعديل <input id="adj-note" value="${calRec ? esc(calRec.text) : ''}"></label>
      <button type="submit">تطبيق التعديل وإنشاء نسخة جديدة من الخطة</button>
    </form>
    <h3>سجل الخطط</h3>
    ${d.plans.length ? `<table><thead><tr><th>النسخة</th><th>النظام</th><th>السعرات</th><th>الملاحظة</th><th>التاريخ</th><th></th></tr></thead><tbody>${planRows}</tbody></table>` : '<p class="muted">لا توجد خطط مسجلة بعد.</p>'}
  </div>

  <div class="card">
    <h2>📅 المتابعة الأسبوعية</h2>
    <form id="checkin-form">
      <div class="form-row">
        <label>التاريخ <input id="ci-date" type="date" value="${todayStr()}" required></label>
        <label>الوزن (كجم) * <input id="ci-weight" type="number" step="0.1" required></label>
      </div>
      <div class="form-row">
        <label>محيط الخصر (سم) <input id="ci-waist" type="number" step="0.1"></label>
        <label>نسبة الالتزام % <input id="ci-adherence" type="number" min="0" max="100" value="80"></label>
      </div>
      <div class="form-row">
        <label>ساعات النوم <input id="ci-sleep" type="number" step="0.5" min="0" max="16"></label>
        <label>ملاحظات <input id="ci-notes"></label>
      </div>
      <button type="submit">تسجيل المتابعة</button>
    </form>
    ${checkins.length ? `<table><thead><tr><th>التاريخ</th><th>الوزن</th><th>الخصر</th><th>الالتزام</th><th>النوم</th><th>ملاحظات</th><th></th></tr></thead><tbody>${checkinRows}</tbody></table>` : '<p class="muted">لا توجد متابعات بعد.</p>'}
  </div>

  <div class="card">
    <h2>✏️ تعديل بيانات العميل</h2>
    <form id="edit-client-form">${clientFormFields(c)}<button type="submit">حفظ التعديلات</button></form>
    <button class="danger" data-action="delete-client" data-id="${c.id}">حذف العميل</button>
  </div>

  <div class="card weekly-sheet print-only" id="weekly-sheet">
    <h2>ورقة المتابعة الأسبوعية</h2>
    <p style="text-align:center" class="muted">عيادة التغذية — د. محمد ماهر | الجمعة ${esc(d.next_friday)}</p>
    <div class="kv"><span>العميل</span><b>${esc(c.name)}</b></div>
    <div class="kv"><span>السن / النوع</span><b>${c.age ?? '—'} / ${c.sex === 'female' ? 'أنثى' : 'ذكر'}</b></div>
    <div class="kv"><span>الهدف</span><b>${esc(GOAL_LABELS[c.goal] || c.goal)} — المستهدف: ${fmt(c.target_weight_kg)} كجم</b></div>
    <div class="kv"><span>النظام الحالي</span><b>${esc(dietName(c.diet_id))} — ${fmt(c.calories, 0)} سعرة/يوم</b></div>
    <div class="kv"><span>الأمراض المصاحبة</span><b>${esc(condLabels)}</b></div>
    <div class="kv"><span>الوزن هذا الأسبوع</span><b>${fmt(an.last_weight)} كجم</b></div>
    <div class="kv"><span>الوزن الأسبوع الماضي</span><b>${prev ? fmt(prev.weight_kg) + ' كجم' : '—'}</b></div>
    <div class="kv"><span>التغير هذا الأسبوع</span><b>${last && prev ? fmt(last.weight_kg - prev.weight_kg) + ' كجم' : '—'}</b></div>
    <div class="kv"><span>التغير الكلي</span><b>${fmt(an.total_change)} كجم</b></div>
    <div class="kv"><span>BMI</span><b>${fmt(an.bmi)}</b></div>
    <div class="kv"><span>نسبة الالتزام</span><b>${fmt(an.adherence, 0)}%</b></div>
    <h3>قرار الجلسة</h3>
    <p><b>${esc(an.verdict_label)}</b></p>
    ${an.recommendations.map(r => `<p>• ${esc(r.text)}</p>`).join('') || '<p>الوضع مستقر — استمر على الخطة الحالية.</p>'}
    <h3>نقاط النقاش</h3>
    <p>________________________________________________________</p>
    <p>________________________________________________________</p>
    <p>________________________________________________________</p>
    <p class="muted">الجمعة القادمة: ${esc(d.next_friday)}</p>
    <p class="sig">د. محمد ماهر<br><span dir="ltr">Pharmacist</span></p>
  </div>
  <div class="card diet-sheet print-only" id="diet-sheet">
    <h2>ورقة النظام الغذائي</h2>
    <p style="text-align:center" class="muted">عيادة التغذية — د. محمد ماهر | الجمعة ${esc(d.next_friday)}</p>
    <div class="kv"><span>العميل</span><b>${esc(c.name)}</b></div>
    <div class="kv"><span>النظام</span><b>${esc(dietName(c.diet_id))}</b></div>
    <div class="kv"><span>السعرات اليومية</span><b>${c.calories ? fmt(c.calories, 0) + ' سعرة/يوم' : '—'}</b></div>
    <h3>وجبات اليوم</h3>
    ${mealPlanHtml(dietById(c.diet_id), c.calories)}
    <p class="muted">الجمعة القادمة: ${esc(d.next_friday)}</p>
    <p class="sig">د. محمد ماهر<br><span dir="ltr">Pharmacist</span></p>
  </div>
  <div class="card no-print">
    <button data-action="print-sheet">🖨️ طباعة الورقة الأسبوعية</button>
    <button data-action="print-diet" class="secondary">🖨️ طباعة ورقة النظام</button>
  </div>`;
}

// ---------- Diets library ----------
function renderDiets() {
  return `
  <div class="card">
    <h2>📚 مكتبة الأنظمة الغذائية (${diets.length} نظامًا)</h2>
    <p class="muted">مرجع سريع أثناء الجلسة — كل نظام فيه المبدأ والمسموح والممنوع ولمين ينفع ولمين ممنوع.</p>
    ${diets.map(d => `<div class="diet-card">
      <h3>${esc(d.name)}</h3>
      <p><b>المبدأ:</b> ${esc(d.principle)}</p>
      <p><b>المسموح:</b> ${esc(d.allowed)}</p>
      <p><b>الممنوع:</b> ${esc(d.forbidden)}</p>
      <p><b>ينفع لمين:</b> ${esc(d.forWhom)}</p>
      <p><b>احذر:</b> ${esc(d.avoid)}</p>
    </div>`).join('')}
  </div>`;
}

// ---------- Settings ----------
function renderSettings() {
  return `
  <div class="card">
    <h2>⚙️ الإعدادات</h2>
    <h3>تغيير الباسورد الخاص بيك</h3>
    <form id="change-password-form">
      <label>الباسورد الحالي <input id="pw-current" type="password" required></label>
      <label>الباسورد الجديد (6 حروف على الأقل) <input id="pw-new" type="password" required></label>
      <button type="submit">تغيير الباسورد</button>
    </form>
  </div>
  <div class="card">
    <h2>💾 نسخة احتياطية</h2>
    <p class="muted">حمّل نسخة من قاعدة البيانات واحتفظ بها خارج الخادم. نسخة أسبوعية على الأقل.</p>
    <a href="/api/backup"><button type="button">تحميل نسخة احتياطية</button></a>
  </div>
  <div class="card">
    <h2>ℹ️ عن التطبيق</h2>
    <p class="muted">متابعة التغذية — د. محمد ماهر. بيانات العملاء محفوظة على الخادم ومتزامنة بين كل الأجهزة. الدخول بحساب واحد خاص بيك فقط.</p>
  </div>`;
}

// ---------- Boot ----------
(async () => {
  try {
    const data = await api('/api/me');
    user = data.user;
    await enterApp();
  } catch (e) { /* stay on login */ }
})();
