const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app'), dlg = $('#dlg');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const LOGO = '<svg viewBox="0 0 76 58" fill="currentColor" aria-hidden="true"><g transform="translate(0,58) scale(0.1,-0.1)"><path d="M135 400 l-130 -130 133 -133 132 -132 130 130 130 130 -133 133 -132 132 -130 -130z"/><path d="M427 492 l-37 -38 90 -89 c50 -49 90 -94 90 -100 0 -5 -41 -50 -90 -100 l-90 -91 35 -34 35 -34 133 132 132 132 -130 130 -131 130 -37 -38z"/></g></svg>';
const CAT = { main: 'Основные площади', mini: 'Мини-офисы', maxi: 'Макси-офисы', infinite: 'Infinite Space', hub: 'KEN DALA HUB', conference: 'Конференц-зал', fitness: 'Фитнес-центр', restaurant: 'Ресторан', own: 'Администрация БЦ', other: 'Прочее' };
const ROLE = { admin: 'Администратор', editor: 'Редактор', viewer: 'Только просмотр' };
const BLOCK = { A: 'Блок A', B: 'Блок B', AB: 'Блоки A и B', C: 'Блок C' };
const ST = { ok: 'Действует', soon: 'Скоро истекает', late: 'Срок истёк', next: 'Ещё не начался', done: 'Завершён', off: 'Расторгнут', nodoc: 'Договор не внесён', own: 'Администрация БЦ', free: 'Свободно' };
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const SOON = 90;

const KIND = { tenant: 'Арендатор', guest: 'Гостевое', admin: 'Администрация БЦ', disabled: 'Для инвалидов', charge: 'Зарядка для авто', free: 'Свободно', unset: 'Не указано' };

let me = null, D = null, picked = null;
const canEdit = () => me.role !== 'viewer';
// Поиск не различает похожие русские и латинские буквы: «А1» и «A1», «В5» и «B5».
const fold = s => s.trim().toLowerCase().replace(/[авс]/g, c => ({ а: 'a', в: 'b', с: 'c' })[c]);
const money = v => v == null ? '' : new Intl.NumberFormat('ru-RU', { minimumFractionDigits: v % 1 ? 2 : 0, maximumFractionDigits: 2 }).format(v) + ' ₸';
const dt = s => s ? s.split('-').reverse().join('.') : '';
const floorName = f => f ? `${f} этаж` : 'Цокольный этаж';
const plural = (n, a, b, c) => { const x = n % 100, y = n % 10; return `${n} ${x > 10 && x < 20 ? c : y === 1 ? a : y > 1 && y < 5 ? b : c}`; };
const daysTo = d => Math.round((Date.parse(d) - Date.parse(D.today)) / 864e5);

async function api(method, url, body) {
  let r;
  try { r = await fetch('/api' + url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body && JSON.stringify(body) }); }
  catch { throw new Error('Нет связи с сервером. Проверьте, что сайт запущен.'); }
  const j = await r.json();
  if (r.status === 401 && me) { me = null; boot(); }
  if (!r.ok) throw new Error(j.error);
  return j;
}
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 3000); }

// ---------- расчёты ----------
const dayBefore = v => new Date(Date.parse(v) - 864e5).toISOString().slice(0, 10);
// Договор с сервера: исходные условия + доп. соглашения. Дальше c.premises и c.date_end – то, что действует сейчас, c.base – как в самом договоре.
function prepare(c) {
  c.base = { premises: c.premises, date_end: c.date_end };
  c.date_end = c.amendments.findLast(a => a.date_end)?.date_end ?? c.date_end;
  c.segs = [{ date_from: c.date_start, premises: c.base.premises }, ...c.amendments].map((x, i, all) => ({ from: x.date_from, to: all[i + 1] ? dayBefore(all[i + 1].date_from) : c.date_end, premises: x.premises }));
  const last = c.terminated_at && c.terminated_at < c.date_end ? c.terminated_at : c.date_end, day = D.today < last ? D.today : last;
  c.premises = (c.segs.findLast(x => x.from <= day) ?? c.segs[0]).premises;
}
// Истёкший договор завершён, если все его площади уже сданы по другому договору. Иначе он требует внимания.
function markDone() {
  const live = new Set(D.contracts.filter(c => !c.terminated_at && c.date_end >= D.today).flatMap(c => c.segs.filter(x => x.to >= D.today).flatMap(x => x.premises)));
  for (const c of D.contracts) c.done = !c.terminated_at && c.date_end < D.today && c.premises.every(p => live.has(p));
}
const status = c => c.terminated_at ? 'off' : c.done ? 'done' : c.date_start > D.today ? 'next' : c.date_end < D.today ? 'late' : daysTo(c.date_end) <= SOON ? 'soon' : 'ok';
const running = c => ['ok', 'soon'].includes(status(c));
// Плата из доп. соглашения заменяет все ставки договора после его даты.
const rentAt = (c, day) => c.amendments.findLast(a => a.amount != null && a.date_from <= day)?.amount ?? c.steps.findLast(s => s.date_from <= day)?.amount ?? 0;
const rentPeriods = c => [...new Set([...c.steps, ...c.amendments].map(x => x.date_from))].sort().map(from => ({ from, amount: rentAt(c, from) })).filter((x, i, all) => !i || x.amount !== all[i - 1].amount);
const tenantOf = id => D.tenants.find(t => t.id === id);
const contractsOf = id => D.contracts.filter(c => c.tenant_id === id);
const premise = id => D.all.find(p => p.id === id);
const seatsOf = id => D.placements.filter(x => x.tenant_id === id).map(x => x.premise_id);
const TAKEN = ['ok', 'soon', 'late', 'nodoc'], CABINETS = ['mini', 'maxi', 'infinite', 'hub'];
const codes = c => c.premises.map(id => premise(id).code).join(', ');
const areaOf = ids => { const a = ids.map(id => premise(id).area); return a.length && a.every(x => x != null) ? new Intl.NumberFormat('ru-RU').format(a.reduce((s, x) => s + x, 0)) + ' м²' : ''; };
function places(ids) { // «7 этаж, блоки A и B целиком (7A, 7B)»
  const out = [], list = ids.map(premise), has = new Set(ids);
  const whole = (f, bs) => { const all = D.premises.filter(p => p.floor === f && bs.includes(p.block)); return bs.every(b => all.some(p => p.block === b)) && all.every(p => has.has(p.id)); };
  for (const f of [...new Set(list.map(p => p.floor))].sort((a, b) => a - b)) {
    const on = bs => list.filter(p => p.floor === f && bs.includes(p.block)), cs = ps => ps.map(p => p.code).join(', ');
    const full = whole(f, ['A', 'B']);
    if (full) out.push(`${floorName(f)}, блоки A и B целиком (${cs(on(['A', 'B']))})`);
    for (const b of ['A', 'B', 'AB', 'C']) if (on([b]).length && !(full && b.length === 1 && b !== 'C')) out.push(`${floorName(f)}, ${BLOCK[b].replace('Блок', 'блок')}${whole(f, [b]) ? ' целиком' : ''}: ${cs(on([b]))}`);
  }
  return out;
}
const RANK = ['ok', 'soon', 'late', 'next'];
function use(p) { // кто занимает помещение сейчас
  const found = D.contracts.filter(c => !c.terminated_at && !c.done).map(c => {
    if (c.premises.includes(p.id)) {
      let i = c.segs.findIndex(x => x.premises === c.premises); while (c.segs[i + 1]?.premises.includes(p.id)) i++;
      return { c, st: status(c), end: c.segs[i].to };
    }
    const later = c.segs.find(x => x.from > D.today && x.premises.includes(p.id));
    return later && { c, st: 'next', end: later.to };
  }).filter(Boolean).sort((a, b) => RANK.indexOf(a.st) - RANK.indexOf(b.st) || b.end.localeCompare(a.end))[0];
  const seat = D.placements.map(x => x.premise_id === p.id && tenantOf(x.tenant_id)).find(t => t && !t.archived_at);
  if (seat && !['ok', 'soon'].includes(found?.st)) return { st: 'nodoc', t: seat };
  return found ? { ...found, t: tenantOf(found.c.tenant_id) } : { st: p.category === 'own' ? 'own' : 'free' };
}
function accrual(c, y, m) { // начисление за месяц по договору
  const pad = String(m + 1).padStart(2, '0'), first = `${y}-${pad}-01`, last = `${y}-${pad}-${new Date(y, m + 1, 0).getDate()}`;
  const end = c.terminated_at && c.terminated_at < c.date_end ? c.terminated_at : c.date_end;
  if (c.date_start > last || end < first) return 0;
  return rentAt(c, c.date_start > first ? c.date_start : first);
}
const stTag = s => `<span class="st ${s}">${ST[s]}</span>`;

// ---------- вход ----------
async function boot() {
  dlg.open && dlg.close();
  let s; try { s = await api('GET', '/session'); } catch (e) { app.innerHTML = `<main><p class="err">${esc(e.message)}</p></main>`; return; }
  me = s.user;
  if (me) { await load(); return render(); }
  app.innerHTML = `<div class="gate"><div class="mark">${LOGO}</div><form>
    <h1>${s.setup ? 'Создайте администратора' : 'Вход'}</h1>
    <p>${s.setup ? 'Это первая учётная запись. Остальные администратор добавит сам.' : 'Управление арендой бизнес-центра KEN DALA'}</p>
    ${s.setup ? '<label class="f">Имя и фамилия<input name="name" required autocomplete="name"></label>' : ''}
    <label class="f">Логин<input name="login" required autocomplete="username" autocapitalize="none"></label>
    <label class="f">Пароль<input name="password" type="password" required autocomplete="${s.setup ? 'new-password' : 'current-password'}"></label>
    ${s.setup ? '<label class="f">Пароль ещё раз<input name="again" type="password" required autocomplete="new-password"></label><p class="hint">Не короче 10 знаков. Сохраните его в менеджере паролей.</p>' : ''}
    <p class="err" role="alert"></p><div class="acts"><button class="btn main">${s.setup ? 'Создать и войти' : 'Войти'}</button></div></form></div>`;
  onSubmit($('form', app), async v => {
    if (s.setup && v.password !== v.again) throw new Error('Пароли не совпадают.');
    await api('POST', s.setup ? '/setup' : '/login', v); await boot();
  });
}
const load = async () => { D = await api('GET', '/data'); D.all = D.premises; D.premises = D.all.filter(p => !p.retired); D.contracts.forEach(prepare); markDone(); };
function onSubmit(form, fn) {
  form.addEventListener('submit', async e => {
    e.preventDefault(); const b = $('button.main', form), er = $('.err', form); b.disabled = true; er.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); } catch (x) { er.textContent = x.message; er.scrollIntoView({ block: 'nearest' }); } finally { b.disabled = false; }
  });
}

// ---------- каркас ----------
function render() {
  if (!me) return;
  const [page = '', id] = location.hash.replace(/^#\/?/, '').split('/');
  const nav = [['', 'Здание'], ['tenants', 'Арендаторы'], ['premises', 'Помещения'], ['parking', 'Парковка'], ['archive', 'Архив'], ...(me.role === 'admin' ? [['users', 'Доступ']] : [])];
  app.innerHTML = `<header class="top"><a class="brand" href="#/">${LOGO}KEN DALA</a><nav aria-label="Разделы">${nav.map(([k, n]) => `<a href="#/${k}" ${k === (page === 'tenant' ? 'tenants' : page) ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
    <div class="me"><span>${esc(me.name)}</span><button id="out">Выйти</button></div></header><main></main>`;
  $('#out').onclick = async () => { try { await api('POST', '/logout', {}); } finally { me = null; boot(); } };
  const pages = { '': building, tenants: () => tenantList(false), archive: () => tenantList(true), premises: premisesPage, parking: () => parkingPage(+id), users: usersPage, tenant: () => id === 'new' ? tenantNew() : tenantPage(+id) };
  (Object.hasOwn(pages, page) ? pages[page] : building)($('main'));
}
addEventListener('hashchange', () => { render(); scrollTo(0, 0); });
const refresh = async msg => { await load(); render(); if (msg) toast(msg); };

// ---------- здание ----------
function building() {
  const main = $('main'), uses = new Map(D.premises.map(p => [p.id, use(p)]));
  const zone = (f, b) => D.premises.filter(p => p.floor === f && p.block === b);
  const cell = (f, b, extra = '') => {
    const ps = zone(f, b), key = `${f}-${b}`, taken = ps.filter(p => TAKEN.includes(uses.get(p.id).st)).length;
    const names = [...new Set(ps.map(p => uses.get(p.id).t?.name ?? (uses.get(p.id).st === 'own' ? 'Администрация БЦ' : '')).filter(Boolean))];
    const cats = [...new Set(ps.map(p => CAT[p.category]))];
    const free = ps.filter(p => uses.get(p.id).st === 'free').length;
    const cap = ps.length > 1 && !CABINETS.includes(ps[0].category) ? [...names, ...(free ? [names.length ? 'есть свободная часть' : 'Свободно'] : [])].join(', ') : !ps.length ? 'Планировка не внесена' : ps.length > 1 ? `${cats[0]}, занято ${taken} из ${ps.length}` : names[0] ?? (cats[0] === CAT.main ? 'Свободно' : cats[0]);
    return `<button class="cell ${extra}" data-key="${key}" aria-pressed="${picked === key}" aria-label="${floorName(f)}, ${BLOCK[b]}: ${esc(cap)}">
      <span class="wins">${ps.map(p => { const u = uses.get(p.id); return `<i class="w ${u.st}" ${ps.every(x => x.area) ? `style="flex-grow:${p.area}"` : ''} title="${esc(p.code)}: ${esc(u.t?.name ?? ST[u.st])}"></i>`; }).join('')}</span><span class="cap">${esc(cap)}</span></button>`;
  };
  const row = f => `<div class="fl">${f || 'Ц'}</div>` + (zone(f, 'AB').length || !(zone(f, 'A').length || zone(f, 'B').length) ? cell(f, 'AB', 'span2') : cell(f, 'A') + cell(f, 'B')) + (f > 4 ? '' : f ? cell(f, 'C') : '<div></div>');
  const live = D.contracts.filter(running), taken = [...uses.values()].filter(u => TAKEN.includes(u.st)).length, rentable = [...uses.values()].filter(u => u.st !== 'own').length, active = D.tenants.filter(t => !t.archived_at), signed = new Set(live.map(c => c.tenant_id)).size;
  main.innerHTML = `<div class="bar"><h1>Здание</h1>${canEdit() ? '<a class="btn main" href="#/tenant/new">Добавить арендатора</a>' : ''}</div>
    <div class="split"><section aria-label="Разрез здания"><div class="tower"><div></div><div class="blockname">Блок A</div><div class="blockname">Блок B</div><div></div>
      <div class="sky"><div><b>${taken} из ${rentable}</b><span>помещений занято</span></div><div><b>${money(live.reduce((s, c) => s + rentAt(c, D.today), 0))}</b><span>аренда в месяц по договорам</span></div>
      <div><b>${active.length}</b><span>арендаторов, с действующим договором: ${signed}</span></div><div class="blockname">Блок C</div></div>
      ${[9, 8, 7, 6, 5, 4, 3, 2, 1].map(row).join('')}<div class="ground"></div>${row(0)}</div>
      <div class="legend"><span><i class="w ok"></i>Занято</span><span><i class="w nodoc"></i>Занято, договор не внесён</span><span><i class="w soon"></i>Истекает за ${SOON} дней</span><span><i class="w late"></i>Срок истёк</span><span><i class="w next"></i>Договор впереди</span><span><i class="w own"></i>Администрация БЦ</span><span><i class="w"></i>Свободно</span></div>
    </section><div id="side"></div></div>`;
  $$('.cell').forEach(b => b.onclick = () => { picked = picked === b.dataset.key ? null : b.dataset.key; $$('.cell').forEach(x => x.setAttribute('aria-pressed', x.dataset.key === picked)); side(); });
  function side() {
    if (picked) {
      const [f, b] = picked.split('-'), ps = zone(+f, b), zoneCat = CABINETS.find(c => c === ps[0]?.category), zoneText = D.zones.find(z => z.category === zoneCat)?.text ?? '';
      $('#side').innerHTML = `<section class="panel"><header><h2></h2><button class="btn" id="unpick">Закрыть</button></header>
        ${ps.length ? `<div class="scroll"><table><thead><tr><th>Помещение</th><th>Арендатор</th><th>Сдано до</th></tr></thead><tbody>${ps.map(p => { const u = uses.get(p.id); return `<tr><td>${esc(p.code)}<span class="sub">${esc(p.name)}${p.area ? `, ${p.area} м²` : ''}</span></td><td>${u.t ? `<a href="#/tenant/${u.t.id}">${esc(u.t.name)}</a>` : `<span class="st ${u.st}">${ST[u.st]}</span>`}</td><td>${u.st === 'nodoc' ? '<span class="st nodoc">не внесён</span>' : u.c ? `<span class="st ${u.st}">${dt(u.end)}</span>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : `<p class="empty">Помещения этого этажа ещё не внесены. ${canEdit() ? 'Их можно добавить в разделе <a href="#/premises">Помещения</a>.' : ''}</p>`}${zoneText || (canEdit() && zoneCat) ? `<p style="margin-top:14px;white-space:pre-line"><strong>Ресепшн:</strong> ${esc(zoneText) || 'не указан'}</p>${canEdit() ? '<button class="link" id="zone">Изменить контакты</button>' : ''}` : ''}</section>`;
      if ($('#zone')) $('#zone').onclick = () => modal(`Ресепшн: ${CAT[zoneCat]}`, `<div class="grid">${area('text', 'Имя и телефоны', zoneText)}</div>`, 'Сохранить', async v => { await api('PUT', '/zones', { category: zoneCat, text: v.text }); return 'Контакты сохранены'; });
      $('#side h2').textContent = `${floorName(+f)}, ${BLOCK[b][0].toLowerCase() + BLOCK[b].slice(1)}`;
      $('#unpick').onclick = () => { picked = null; $$('.cell').forEach(x => x.setAttribute('aria-pressed', false)); side(); };
      return;
    }
    const hot = D.contracts.filter(c => ['late', 'soon'].includes(status(c))).sort((a, b) => a.date_end.localeCompare(b.date_end));
    $('#side').innerHTML = `<section class="panel"><header><h2>Договоры, требующие внимания</h2></header>${hot.length ? `<div class="scroll"><table><tbody>${hot.map(c => { const n = daysTo(c.date_end); return `<tr><td><a href="#/tenant/${c.tenant_id}">${esc(tenantOf(c.tenant_id).name)}</a><span class="sub">Договор ${esc(c.number)}, ${esc(codes(c))}</span></td><td><span class="st ${status(c)}">${dt(c.date_end)}</span><span class="sub">${n < 0 ? `истёк ${plural(-n, 'день', 'дня', 'дней')} назад` : n ? `осталось ${plural(n, 'день', 'дня', 'дней')}` : 'последний день'}</span></td></tr>`; }).join('')}</tbody></table></div>`
      : `<p class="empty">${D.contracts.length ? `Нет договоров, которые истекли или истекают за ${SOON} дней.` : 'Договоры ещё не внесены. Когда вы их добавите, здесь появятся те, что скоро истекают.'}</p>`}<p class="hint" style="margin-top:12px">Нажмите на этаж, чтобы увидеть его помещения.</p></section>`;
  }
  side();
}

// ---------- арендаторы ----------
let sortBy = { key: 'name', dir: 1 };
// Для алфавита форма собственности и кавычки не важны: «ТОО «Пример»» стоит на букву П, а не среди всех ТОО.
const sortName = n => n.replace(/^(филиал|представительство|компания)\s+/i, '').replace(/^(тоо|ооо|зао|ао|ип)\s+/i, '').replace(/^ик\s+/i, '').replace(/[«»"]/g, '').trim();
function tenantList(arch) {
  const main = $('main'), all = D.tenants.filter(t => !!t.archived_at === arch);
  main.innerHTML = `<div class="bar"><h1>${arch ? 'Архив' : 'Арендаторы'}</h1><input class="search" type="search" placeholder="Название, БИН, договор, помещение" aria-label="Поиск">${!arch && canEdit() ? '<a class="btn main" href="#/tenant/new">Добавить арендатора</a>' : ''}</div><section class="panel" id="list"></section>`;
  const order = new Map(D.all.map((p, i) => [p.id, i])); // этаж, блок, номер
  const placesOf = t => [...new Set([...contractsOf(t.id).filter(c => arch || !c.terminated_at && !c.done).flatMap(c => c.premises), ...seatsOf(t.id)])].sort((a, b) => order.get(a) - order.get(b));
  const compare = (a, b) => {
    const names = sortName(a.name).localeCompare(sortName(b.name), 'ru', { numeric: true });
    if (sortBy.key === 'name') return names * sortBy.dir;
    const [x, y] = [a, b].map(t => order.get(placesOf(t).at(sortBy.dir > 0 ? 0 : -1)));
    return x === undefined || y === undefined ? (x === undefined) - (y === undefined) || names : (x - y) * sortBy.dir || names;
  };
  const head = (key, label) => `<th aria-sort="${sortBy.key === key ? sortBy.dir > 0 ? 'ascending' : 'descending' : 'none'}"><button class="sort" data-sort="${key}">${label}</button></th>`;
  const draw = text => {
    const k = fold(text);
    const rows = all.filter(t => !k || fold([t.name, t.bin, t.contact, t.phone, ...contractsOf(t.id).flatMap(c => [c.number, codes(c)]), codes({ premises: seatsOf(t.id) })].join(' ')).includes(k)).sort(compare);
    $('#list').innerHTML = !rows.length ? `<p class="empty">${k ? 'Ничего не найдено. Измените запрос.' : arch ? 'Архив пуст. Сюда попадают арендаторы, с которыми расторгнут договор.' : 'Арендаторов пока нет.'}</p>`
      : `<div class="scroll"><table><thead><tr>${head('name', 'Арендатор')}${head('places', 'Помещения')}<th>${arch ? 'Расторгнут' : 'Договор до'}</th>${arch ? '<th>Причина</th>' : '<th>Состояние</th><th class="n">Аренда в месяц</th>'}</tr></thead><tbody>${rows.map(t => {
        const cs = contractsOf(t.id), a = cs.filter(c => !c.terminated_at && !c.done), act = a.filter(running), first = [...a].sort((x, y) => x.date_end.localeCompare(y.date_end))[0];
        return `<tr><td><a href="#/tenant/${t.id}">${esc(t.name)}</a><span class="sub">${esc(t.bin && 'БИН ' + t.bin)}</span></td><td>${esc(codes({ premises: placesOf(t) }))}</td>` + (arch ? `<td>${dt(t.archived_at)}</td><td>${esc(t.archive_reason)}</td>` : `<td>${first ? dt(first.date_end) : ''}</td><td>${first ? stTag(status(first)) : seatsOf(t.id).length ? stTag('nodoc') : 'Нет договора'}</td><td class="n">${act.length ? money(act.reduce((s, c) => s + rentAt(c, D.today), 0)) : ''}</td>`) + '</tr>';
      }).join('')}</tbody></table></div>`;
  };
  $('.search').oninput = e => draw(e.target.value); draw('');
  $('#list').onclick = e => {
    const key = e.target.closest('[data-sort]')?.dataset.sort; if (!key) return;
    sortBy = { key, dir: sortBy.key === key ? -sortBy.dir : 1 };
    draw($('.search').value); $(`[data-sort=${key}]`).focus();
  };
}

const FIRST_YEAR = 2020;
let payYear = null; // выбранный год оплаты, по умолчанию текущий
function tenantPage(id) {
  const main = $('main'), t = tenantOf(id);
  if (!t) { main.innerHTML = '<p class="empty">Арендатор не найден. <a href="#/tenants">К списку</a></p>'; return; }
  const cs = contractsOf(id), seats = seatsOf(id), thisYear = +D.today.slice(0, 4), arch = !!t.archived_at, edit = canEdit() && !arch;
  const f = (n, v) => `<div><dt>${n}</dt><dd>${esc(v) || 'Не указано'}</dd></div>`;
  const mains = cs.filter(c => !c.main_id);
  const contractCard = c => {
    const main = cs.find(x => x.id === c.main_id), open = edit && !c.terminated_at, periods = rentPeriods(c);
    return `<div class="contract ${main ? 'extra' : ''}"><header class="bar"><h3>${main ? 'Дополнительный договор' : 'Договор'} ${esc(c.number)}${main ? `<span class="hint">к договору ${esc(main.number)}</span>` : ''}</h3>${stTag(status(c))}</header>
      <dl class="facts">${f('Срок', `${dt(c.date_start)} – ${dt(c.date_end)}`)}${c.terminated_at ? f('Расторгнут', dt(c.terminated_at)) : ''}<div style="grid-column:1/-1"><dt>${c.date_start > D.today ? 'Помещения с начала аренды' : running(c) ? 'Помещения сейчас' : 'Помещения на конец срока'}${areaOf(c.premises) && ', ' + areaOf(c.premises)}</dt><dd>${places(c.premises).map(esc).join('<br>')}</dd></div>${f('Оплата', c.pay_day ? `до ${c.pay_day} числа` : '')}${f('Гарантийный взнос', money(c.deposit))}${f('НДС', c.vat_included ? 'включён в сумму' : 'не включён')}</dl>
      <table style="margin-top:12px"><thead><tr><th>Плата действует</th><th class="n">В месяц</th></tr></thead><tbody>${periods.map((s, i) => `<tr><td>с ${dt(s.from)}${periods[i + 1] ? '' : ` до ${dt(c.date_end)}`}</td><td class="n">${money(s.amount)}</td></tr>`).join('')}</tbody></table>
      ${c.amendments.map((a, i) => {
        const was = c.segs[i].premises, plus = a.premises.filter(p => !was.includes(p)), minus = was.filter(p => !a.premises.includes(p));
        const what = [plus.length && 'добавлено: ' + codes({ premises: plus }), minus.length && 'освобождено: ' + codes({ premises: minus }), a.amount != null && 'плата ' + money(a.amount) + ' в месяц', a.date_end && 'срок до ' + dt(a.date_end)].filter(Boolean);
        return `<div class="amend"><strong>Доп. соглашение ${esc(a.number)}, с ${dt(a.date_from)}</strong><br>${esc(what.join('; ') || 'условия не изменились')}${a.note ? `<br>${esc(a.note)}` : ''}${open ? `<div><button class="link" data-am="${a.id}">Изменить</button> <button class="link" data-amdel="${a.id}">Удалить</button></div>` : ''}</div>`;
      }).join('')}${c.note ? `<p style="margin-top:10px;white-space:pre-line">${esc(c.note)}</p>` : ''}
      ${open ? `<div class="links"><button class="link" data-amend="${c.id}">Изменить площадь или условия с даты</button>${main ? '' : `<button class="link" data-extra="${c.id}">Добавить дополнительный договор</button>`}<button class="link" data-edit="${c.id}">Исправить договор</button><button class="link" data-end="${c.id}">Расторгнуть</button></div>` : ''}</div>`;
  };
  const y = payYear ?? thisYear, years = Array.from({ length: thisYear - FIRST_YEAR + 1 }, (_, i) => thisYear - i);
  const payTable = y => {
    const sums = MONTHS.map((_, m) => cs.reduce((s, c) => s + accrual(c, y, m), 0)), total = sums.reduce((a, b) => a + b, 0);
    return `<table><thead><tr><th>Месяц</th><th class="n">Начислено</th><th class="n">Оплачено</th></tr></thead><tbody>${sums.map((s, m) => `<tr><td>${MONTHS[m]}</td><td class="n">${s ? money(s) : '–'}</td><td class="n">нет данных</td></tr>`).join('')}<tr><th>За ${y} год</th><th class="n">${total ? money(total) : '–'}</th><th></th></tr></tbody></table>`;
  };
  main.innerHTML = `<div class="bar"><h1>${esc(t.name)}</h1>${edit ? '<button class="btn" id="edit">Изменить карточку</button><button class="btn danger" id="arch">Расторгнуть и в архив</button>' : arch && canEdit() ? '<button class="btn" id="restore">Вернуть из архива</button>' : ''}</div>
    ${arch ? `<div class="notice">В архиве с ${dt(t.archived_at)}. ${esc(t.archive_reason)}</div>` : ''}
    <div class="two"><div>
      <section class="panel"><header><h2>Договоры</h2>${edit ? '<button class="btn" id="addc">Добавить договор</button>' : ''}</header>
      ${seats.length || edit ? `<div style="padding:0 0 14px"><div class="bar" style="margin:0 0 4px"><h3 style="flex:1">Размещение без договора</h3>${edit ? '<button class="link" id="seats">Изменить размещение</button>' : ''}</div>${seats.length ? places(seats).map(esc).join('<br>') + `<p class="hint">${arch ? 'Помещения, которые арендатор занимал.' : 'Внесите договор, и эти помещения перейдут в него.'}</p>` : '<p class="hint">Нет.</p>'}</div>` : ''}
      ${cs.length ? mains.map(c => contractCard(c) + cs.filter(x => x.main_id === c.id).map(x => contractCard(x)).join('')).join('') : '<p class="empty">Договоров нет.</p>'}</section>
      <section class="panel"><header><h2>Реквизиты и контакты</h2></header><dl class="facts">${f('БИН/ИИН', t.bin)}${f('Вид деятельности', t.activity)}${f('Руководитель', t.director)}${f('Контактное лицо', t.contact)}${f('Телефон', t.phone)}${f('Почта', t.email)}${f('Юридический адрес', t.legal_address)}${f('Банк', t.bank)}${f('ИИК', t.iik)}${f('БИК', t.bik)}${f('Кбе', t.kbe)}</dl>${t.note ? `<p style="margin-top:14px;white-space:pre-line">${esc(t.note)}</p>` : ''}</section>
    </div><div>${spotsOf(id).length || edit ? `<section class="panel"><header><h2>Парковка</h2>${spotsOf(id).length ? `<a href="#/parking/${id}">Показать на плане</a>` : ''}</header>${spotsOf(id).length ? `<p>${esc(ranges(spotsOf(id)))}<span class="hint"> (${plural(spotsOf(id).length, 'место', 'места', 'мест')})</span></p>` : '<p class="empty">Мест нет. Их назначают в разделе <a href="#/parking">Парковка</a>.</p>'}</section>` : ''}<section class="panel"><header><h2>Оплата</h2><label class="year">Год <select id="year">${years.map(v => `<option ${v === y ? 'selected' : ''}>${v}</option>`).join('')}</select></label></header>
      <div id="pay">${payTable(y)}</div>
      <p class="hint" style="margin-top:12px">Начислено по условиям договоров, по ставке на начало месяца. Неполные месяцы показаны полной суммой. Оплаты появятся после подключения выгрузки из 1С.</p></section></div></div>`;
  $('#year').onchange = e => { payYear = +e.target.value; $('#pay').innerHTML = payTable(payYear); };
  if (edit) {
    $('#edit').onclick = () => modal('Карточка арендатора', tenantFields(t), 'Сохранить', async v => { await api('PUT', `/tenants/${id}`, v); return 'Карточка сохранена'; });
    $('#addc').onclick = () => contractModal('Новый договор', null, seats, v => api('POST', `/tenants/${id}/contracts`, v));
    $$('[data-extra]').forEach(b => b.onclick = () => contractModal('Дополнительный договор', null, seats, v => api('POST', `/tenants/${id}/contracts`, v), +b.dataset.extra));
    $$('[data-amend]').forEach(b => b.onclick = () => amendModal(cs.find(c => c.id === +b.dataset.amend)));
    const amOf = v => cs.flatMap(c => c.amendments.map(a => [c, a])).find(([, a]) => a.id === +v);
    $$('[data-am]').forEach(b => b.onclick = () => amendModal(...amOf(b.dataset.am)));
    $$('[data-amdel]').forEach(b => b.onclick = () => { const [, a] = amOf(b.dataset.amdel); modal('Удалить доп. соглашение', `<p>Соглашение ${esc(a.number)} с ${dt(a.date_from)} будет удалено, и договор вернётся к прежним условиям. Удаляйте, только если оно внесено по ошибке.</p>`, 'Удалить', async () => { await api('DELETE', `/amendments/${a.id}`); return 'Соглашение удалено'; }); });
    $$('[data-edit]').forEach(b => b.onclick = () => contractModal('Исправить договор', cs.find(c => c.id === +b.dataset.edit), [], v => api('PUT', `/contracts/${b.dataset.edit}`, v)));
    $$('[data-end]').forEach(b => b.onclick = () => modal('Расторгнуть договор', `<p>Помещения освободятся. Арендатор останется в списке действующих.</p>${cs.some(x => x.main_id === +b.dataset.end && !x.terminated_at) ? '<label class="check" style="margin-top:10px"><input type="checkbox" name="with_additional" checked>Расторгнуть и дополнительные договоры</label>' : ''}<div class="grid" style="margin-top:14px">${inp('date', 'Дата расторжения', D.today, 'type="date" required')}</div>`, 'Расторгнуть', async v => { await api('POST', `/contracts/${b.dataset.end}/terminate`, v); return 'Договор расторгнут'; }));
    $('#seats').onclick = () => modal('Где размещён арендатор', `<p>Отметьте помещения, на которые договор ещё не внесён.</p><div style="margin-top:14px">${pickField(new Set(seats), id)}</div>`, 'Сохранить размещение', async () => { await api('PUT', `/tenants/${id}/placement`, { premises: $$('[data-premise]:checked', dlg).map(x => +x.dataset.premise) }); return 'Размещение сохранено'; }, wirePick);
    $('#arch').onclick = () => modal('Расторгнуть и перенести в архив', `<p>Все договоры арендатора будут расторгнуты, помещения и парковочные места освободятся. Карточка и история сохранятся в архиве.</p><div class="grid" style="margin-top:14px">${inp('date', 'Дата расторжения', D.today, 'type="date" required')}${inp('reason', 'Причина', '', '', 'wide')}</div>`, 'Перенести в архив', async v => { await api('POST', `/tenants/${id}/archive`, v); return 'Арендатор в архиве'; });
  } else if ($('#restore')) $('#restore').onclick = () => modal('Вернуть из архива', '<p>Карточка вернётся к действующим арендаторам. Расторгнутые договоры останутся расторгнутыми, новый нужно будет добавить.</p>', 'Вернуть', async () => { await api('POST', `/tenants/${id}/restore`, {}); return 'Арендатор возвращён'; });
}

// ---------- формы ----------
const inp = (name, label, v = '', attrs = '', cls = '') => `<label class="f ${cls}">${label}<input name="${name}" value="${esc(v)}" ${attrs}></label>`;
const area = (name, label, v = '') => `<label class="f wide">${label}<textarea name="${name}" rows="3">${esc(v)}</textarea></label>`;
const sel = (name, label, opts, v) => `<label class="f">${label}<select name="${name}">${Object.entries(opts).map(([k, n]) => `<option value="${k}" ${k == v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>`;
const tenantFields = (t = {}) => `<div class="grid">${inp('name', 'Название арендатора', t.name, 'required', 'wide')}${inp('bin', 'БИН/ИИН', t.bin, 'inputmode="numeric"')}${inp('activity', 'Вид деятельности', t.activity)}${inp('director', 'Руководитель', t.director)}</div>
  <fieldset><legend>Контакты</legend><div class="grid">${inp('contact', 'Контактное лицо', t.contact)}${inp('phone', 'Телефон', t.phone, 'type="tel"')}${inp('email', 'Почта', t.email, 'type="email"')}</div></fieldset>
  <fieldset><legend>Реквизиты</legend><div class="grid">${inp('legal_address', 'Юридический адрес', t.legal_address, '', 'wide')}${inp('bank', 'Банк', t.bank)}${inp('iik', 'ИИК', t.iik)}${inp('bik', 'БИК', t.bik)}${inp('kbe', 'Кбе', t.kbe)}${area('note', 'Примечание', t.note)}</div></fieldset>`;
const stepRow = (s = {}, first) => `<div class="step">${first ? '<label class="f">Плата действует<input value="с начала аренды" disabled></label>' : `<label class="f">Плата действует с<input type="date" data-from value="${esc(s.date_from)}" required></label>`}<label class="f">Сумма в месяц, ₸<input type="number" data-amount min="0" step="0.01" value="${esc(s.amount)}" required></label>${first ? '' : '<button type="button" class="btn" data-del>Убрать</button>'}</div>`;
const wholeFloor = f => D.premises.filter(p => p.floor === f && ['A', 'B'].includes(p.block));
function contractFields(c, seats = [], tenantId = 0, mainId = c?.main_id) {
  const chosen = new Set(c?.base.premises ?? (mainId ? [] : seats));
  const mains = contractsOf(tenantId).filter(x => !x.main_id && x.id !== c?.id), hasExtra = c && contractsOf(tenantId).some(x => x.main_id === c.id);
  return `${c?.amendments.length ? '<p class="hint" style="margin-bottom:12px">Здесь условия самого договора, до доп. соглашений. Изменения с определённой даты вносите доп. соглашением.</p>' : ''}<div class="grid">${mains.length && !hasExtra ? sel('main_id', 'Вид договора', { '': 'Основной', ...Object.fromEntries(mains.map(m => [m.id, `Дополнительный к ${esc(m.number)}`])) }, mainId ?? '') : ''}${inp('number', 'Номер договора', c?.number, 'required')}${inp('date_signed', 'Дата подписания', c?.date_signed, 'type="date"')}${inp('date_start', 'Начало аренды', c?.date_start, 'type="date" required')}${inp('date_end', 'Окончание аренды', c?.base.date_end, 'type="date" required')}${inp('pay_day', 'Оплата до какого числа месяца', c?.pay_day, 'type="number" min="1" max="31"')}${inp('deposit', 'Гарантийный взнос, ₸', c?.deposit, 'type="number" min="0" step="0.01"')}</div>
  <fieldset><legend>Помещения</legend>${pickField(chosen, tenantId, c?.id)}</fieldset>
  <fieldset><legend>Арендная плата</legend><div data-steps>${(c?.steps ?? [{}]).map((s, i) => stepRow(s, !i)).join('')}</div><button type="button" class="btn" data-addstep>Добавить изменение платы</button>
  <label class="check" style="margin-top:10px"><input type="checkbox" name="vat_included" ${!c || c.vat_included ? 'checked' : ''}>Сумма включает НДС</label></fieldset>
  <fieldset><div class="grid">${area('contract_note', 'Примечание к договору', c?.note)}</div></fieldset>`;
}
function pickField(chosen, tenantId, contractId) {
  const groups = Object.groupBy(D.premises, p => `${floorName(p.floor)}, ${BLOCK[p.block].replace('Блок', 'блок')}`);
  return `<div class="pick">${Object.entries(groups).map(([g, ps]) => `<h3>${g}${ps.length > 1 ? ` <button type="button" class="link hint" data-all="${ps.map(p => p.id)}">выбрать все</button>` : ''}${ps[0].block === 'A' && wholeFloor(ps[0].floor).some(p => p.block === 'B') ? ` <button type="button" class="link hint" data-all="${wholeFloor(ps[0].floor).map(p => p.id)}">весь этаж, блоки A и B</button>` : ''}</h3><div class="opts">${ps.map(p => { const u = use(p), other = u.t && u.st !== 'late' && (u.c ? u.c.id !== contractId : u.t.id !== tenantId); return `<label class="check" title="${esc(other ? u.t.name + (u.c ? ', до ' + dt(u.end) : ', договор не внесён') : p.name)}"><input type="checkbox" data-premise="${p.id}" ${other ? 'data-busy' : ''} ${chosen.has(p.id) ? 'checked' : ''}><span>${esc(p.code)}${other ? ' <span class="hint">занято</span>' : ''}</span></label>`; }).join('')}</div>`).join('')}</div><p class="hint" data-sum aria-live="polite" style="margin-top:8px"></p><p class="hint">Можно отметить любые помещения на разных этажах. Если сдаётся часть площади, сначала разделите её в разделе «Помещения».</p>`;
}
function wirePick(root) {
  const boxes = $$('[data-premise]', root), sum = skipped => {
    const ids = boxes.filter(x => x.checked).map(x => +x.dataset.premise);
    $('[data-sum]', root).textContent = (ids.length ? `Выбрано: ${places(ids).join('; ')}${areaOf(ids) && ', всего ' + areaOf(ids)}.` : 'Помещения не выбраны.') + (skipped ? ` Занятые пропущены: ${skipped}.` : '');
  };
  boxes.forEach(x => x.onchange = () => sum());
  $$('[data-all]', root).forEach(b => b.onclick = () => {
    const ids = b.dataset.all.split(','), set = boxes.filter(x => ids.includes(x.dataset.premise)), open = set.filter(x => !('busy' in x.dataset) || x.checked), on = !open.every(x => x.checked);
    open.forEach(x => { x.checked = on; }); sum(on || !open.length ? set.length - open.length : 0);
  });
  sum();
}
function wireSteps(root) {
  wirePick(root);
  $('[data-addstep]', root).onclick = () => $('[data-steps]', root).insertAdjacentHTML('beforeend', stepRow());
  $('[data-steps]', root).onclick = e => e.target.closest('[data-del]')?.closest('.step').remove();
}
const readContract = (root, v) => ({ main_id: v.main_id, number: v.number, date_signed: v.date_signed, date_start: v.date_start, date_end: v.date_end, pay_day: v.pay_day, deposit: v.deposit, vat_included: !!v.vat_included, note: v.contract_note,
  premises: $$('[data-premise]:checked', root).map(x => +x.dataset.premise), steps: $$('.step', root).map(s => ({ date_from: $('[data-from]', s)?.value, amount: $('[data-amount]', s).value })) });
function modal(title, body, action, fn, after) {
  dlg.innerHTML = `<form><h2>${title}</h2>${body}<p class="err" role="alert"></p><div class="acts"><button class="btn main">${action}</button><button type="button" class="btn" data-x>Отмена</button></div></form>`;
  $('[data-x]', dlg).onclick = () => dlg.close(); after?.(dlg);
  onSubmit($('form', dlg), async v => { const msg = await fn(v); dlg.close(); await refresh(msg); });
  dlg.showModal();
}
const contractModal = (title, c, seats, save, mainId) => modal(title, contractFields(c, seats, c?.tenant_id ?? +location.hash.split('/')[2], mainId), 'Сохранить договор', async v => { await save(readContract(dlg, v)); return 'Договор сохранён'; }, wireSteps);

function amendModal(c, a) { // условия договора c меняются с выбранной даты
  const i = a ? c.amendments.indexOf(a) : c.segs.length - 1;
  modal(`${a ? 'Доп. соглашение' : 'Новое доп. соглашение'} к договору ${esc(c.number)}`, `<div class="grid">${inp('number', 'Номер соглашения', a?.number, 'required')}${inp('date_signed', 'Дата подписания', a?.date_signed, 'type="date"')}${inp('date_from', 'Новые условия действуют с', a?.date_from, 'type="date" required')}${inp('amount', 'Новая плата в месяц, ₸', a?.amount, 'type="number" min="0" step="0.01"')}${inp('date_end', 'Новое окончание аренды', a?.date_end, 'type="date"')}</div>
    <p class="hint" style="margin-top:8px">Плату и окончание заполняйте, только если они меняются. Плата указывается за всю площадь по договору.</p>
    <fieldset><legend>Помещения после изменения</legend><p class="hint">Отмечено то, что занято сейчас. Снимите освобождаемое, отметьте новое.</p>${pickField(new Set(a?.premises ?? c.segs[i].premises), c.tenant_id, c.id)}</fieldset><fieldset><div class="grid">${area('note', 'Примечание', a?.note)}</div></fieldset>`, 'Сохранить соглашение', async v => {
    await api(a ? 'PUT' : 'POST', a ? `/amendments/${a.id}` : `/contracts/${c.id}/amendments`, { ...v, premises: $$('[data-premise]:checked', dlg).map(x => +x.dataset.premise) }); return 'Соглашение сохранено';
  }, wirePick);
}

function tenantNew() {
  const main = $('main');
  if (!canEdit()) { main.innerHTML = '<p class="empty">У вас права только на просмотр.</p>'; return; }
  main.innerHTML = `<div class="bar"><h1>Новый арендатор</h1></div><form><section class="panel">${tenantFields()}</section>
    <section class="panel"><header><h2>Договор</h2><label class="check"><input type="checkbox" id="with" checked>Внести договор сейчас</label></header><fieldset id="cf" style="margin:0">${contractFields()}</fieldset></section>
    <p class="err" role="alert"></p><div class="acts"><button class="btn main">Добавить арендатора</button><a class="btn" href="#/tenants">Отмена</a></div></form>`;
  const form = $('form', main), cf = $('#cf'); wireSteps(cf);
  $('#with').onchange = e => { cf.hidden = cf.disabled = !e.target.checked; };
  onSubmit(form, async v => {
    const r = await api('POST', '/tenants', { tenant: v, contract: $('#with').checked ? readContract(cf, v) : null });
    await load(); location.hash = `#/tenant/${r.id}`; toast('Арендатор добавлен');
  });
}

// ---------- помещения ----------
function premisesPage() {
  const main = $('main');
  main.innerHTML = `<div class="bar"><h1>Помещения</h1><input class="search" type="search" placeholder="Номер, тип, арендатор" aria-label="Поиск">${canEdit() ? '<button class="btn main" id="addp">Добавить помещение</button>' : ''}</div><div class="notice">Номера кабинетов, мини- и макси-офисов настоящие. У основных площадей они временные, до готовности планов этажей.</div><section class="panel"><div class="scroll"><table><thead><tr><th>Номер</th><th>Тип</th><th>Где</th><th class="n">Площадь, м²</th><th class="n">Мест</th><th>Арендатор</th><th></th></tr></thead><tbody></tbody></table></div></section>`;
  const form = p => modal(p ? `Помещение ${esc(p.code)}` : 'Новое помещение', `<div class="grid">${inp('code', 'Номер', p?.code, 'required')}${inp('name', 'Название', p?.name, 'required')}${sel('category', 'Тип', CAT, p?.category)}${sel('floor', 'Этаж', Object.fromEntries([...Array(10).keys()].map(f => [f, floorName(f)])), p?.floor ?? 1)}${sel('block', 'Блок', BLOCK, p?.block)}${inp('area', 'Площадь, м²', p?.area, 'type="number" min="0" step="0.01"')}${inp('seats', 'Рабочих мест', p?.seats, 'type="number" min="0"')}${area('note', 'Примечание', p?.note)}</div>`, p ? 'Сохранить' : 'Добавить', async v => { await api(p ? 'PUT' : 'POST', '/premises' + (p ? '/' + p.id : ''), v); return 'Помещение сохранено'; });
  const draw = k => {
    $('tbody', main).innerHTML = D.premises.map(p => [p, use(p)]).filter(([p, u]) => fold([p.code, p.name, CAT[p.category], u.t?.name, floorName(p.floor)].join(' ')).includes(k)).map(([p, u]) => `<tr><td>${esc(p.code)}</td><td>${CAT[p.category]}<span class="sub">${esc(p.name)}</span></td><td>${floorName(p.floor)}, ${BLOCK[p.block].replace('Блок', 'блок')}</td><td class="n">${p.area ?? '–'}</td><td class="n">${p.seats ?? '–'}</td><td>${u.t ? `<a class="st ${u.st}" href="#/tenant/${u.t.id}">${esc(u.t.name)}</a>` : `<span class="st ${u.st}">${ST[u.st]}</span>`}</td><td>${canEdit() ? `<button class="link" data-p="${p.id}">Изменить</button> <button class="link" data-split="${p.id}">Разделить</button>${p.parent_id ? ` <button class="link" data-merge="${p.id}">Объединить</button>` : ''}` : ''}</td></tr>`).join('') || '<tr><td colspan="7">Ничего не найдено. Измените запрос.</td></tr>';
  };
  $('.search').oninput = e => draw(fold(e.target.value)); draw('');
  $('tbody', main).onclick = e => { const b = e.target.closest('[data-p]'); if (b) form(premise(+b.dataset.p));
    const s = e.target.closest('[data-split]'), m = e.target.closest('[data-merge]');
    if (s) splitModal(premise(+s.dataset.split));
    if (m) { const p = premise(+m.dataset.merge); modal('Объединить части', `<p>Все части снова станут одним помещением ${esc(premise(p.parent_id).code)}. Если сдана только одна из частей, объединить не получится.</p>`, 'Объединить', async () => { await api('POST', `/premises/${p.id}/merge`, {}); return 'Части объединены'; }); }
  };
  if ($('#addp')) $('#addp').onclick = () => form();
}

function splitModal(p) {
  const row = i => `<div class="step"><label class="f">Номер части<input data-code value="${esc(p.code)}-${i}" required></label><label class="f">Площадь, м²<input type="number" data-area min="0" step="0.01" value="${i < 3 && p.area ? Math.floor(p.area * 50) / 100 : ''}"></label>${i > 2 ? '<button type="button" class="btn" data-del>Убрать</button>' : ''}</div>`;
  const u = use(p);
  modal(`Разделить ${esc(p.code)}`, `<p>Каждую часть можно будет сдать отдельно.${p.area ? ` Общая площадь ${p.area} м².` : ''} Части потом можно объединить обратно.</p>${u.t ? `<p style="margin-top:8px">Сейчас здесь ${esc(u.t.name)}. Договор перейдёт на все части, лишнюю можно снять в договоре.</p>` : ''}<div data-parts style="margin-top:14px">${row(1)}${row(2)}</div><button type="button" class="btn" data-more>Добавить часть</button>`, 'Разделить', async () => {
    await api('POST', `/premises/${p.id}/split`, { parts: $$('.step', dlg).map(s => ({ code: $('[data-code]', s).value, area: $('[data-area]', s).value })) }); return 'Помещение разделено';
  }, root => {
    let n = 2;
    $('[data-more]', root).onclick = () => $('[data-parts]', root).insertAdjacentHTML('beforeend', row(++n));
    $('[data-parts]', root).onclick = e => e.target.closest('[data-del]')?.closest('.step').remove();
  });
}

// ---------- парковка ----------
const spotsOf = id => D.parking.filter(s => s.tenant_id === id);
const byCode = (a, b) => a.code.localeCompare(b.code, 'ru', { numeric: true });
function ranges(spots) { // 10, 11, 12, 114 → «10–12, 114»
  const nums = spots.map(s => s.code).filter(c => /^\d+$/.test(c)).map(Number).sort((a, b) => a - b), out = [];
  for (const n of nums) { const l = out.at(-1); if (l && l[1] === n - 1) l[1] = n; else out.push([n, n]); }
  return [...out.map(([a, b]) => a === b ? a : b === a + 1 ? `${a}, ${b}` : `${a}–${b}`), ...spots.filter(s => !/^\d+$/.test(s.code)).sort(byCode).map(s => s.code)].join(', ');
}
function parseSpots(text) { // «10-28, 114, 5а» → места
  const out = new Set();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)[-–](\d+)$/.exec(part), list = m && +m[2] - +m[1] >= 0 && +m[2] - +m[1] < 1000 ? Array.from({ length: +m[2] - +m[1] + 1 }, (_, i) => String(+m[1] + i)) : [part];
    for (const c of list) out.add(D.parking.find(s => fold(s.code) === fold(c)) ?? (() => { throw new Error(`Места ${c} нет на плане.`); })());
  }
  return [...out];
}
const holderKey = s => s.kind === 'tenant' ? s.tenant_id ? 't' + s.tenant_id : 'h' + s.holder : s.kind;
const holderName = s => s.kind === 'tenant' ? s.tenant_id ? tenantOf(s.tenant_id).name : s.holder : KIND[s.kind];
// «40, 57 (9 этаж); 30, 31 (8 этаж)»: места с разными примечаниями перечислены отдельно
const byNote = list => Object.entries(Object.groupBy(list, s => s.note)).map(([n, l]) => ranges(l) + (n ? ` (${n})` : '')).join('; ');
const spotGroups = () => Object.values(Object.groupBy(D.parking, holderKey)).map(list => ({ key: holderKey(list[0]), name: holderName(list[0]), kind: list[0].kind, list }));
// Через какие КПП можно въехать и выехать. Правило указано у каждого места (route).
const ROUTES = { 1: { in: [5], out: [4, 5] }, 2: { in: [6], out: [3, 4, 5, 6] } };
const gateList = ns => 'КПП ' + ns.map(n => '№' + n).join(', ');
const routesOf = list => Object.entries(Object.groupBy(list, s => s.route)).map(([r, spots]) => ({ spots, in: gateList(ROUTES[r].in), out: gateList(ROUTES[r].out) }));
function wrapText(c, text, width) {
  const lines = [''];
  for (const word of text.split(' ')) { const next = lines.at(-1) ? lines.at(-1) + ' ' + word : word; if (lines.at(-1) && c.measureText(next).width > width) lines.push(word); else lines[lines.length - 1] = next; }
  return lines;
}
// Подписи у КПП для выбранных мест: одинаковый расчёт для экрана и для PDF. Если КПП разрешён не всем местам, перечисляем, каким.
const GATE_FONT = '"Segoe UI",sans-serif', measure = document.createElement('canvas').getContext('2d');
function gateLabels(W, H, set) {
  const size = W * .0072, pad = size * .45, line = size * 1.25; measure.font = `600 ${size}px ${GATE_FONT}`;
  return Object.entries(D.plan.gates ?? {}).map(([n, g]) => {
    const rows = [['Въезд', 'in', '#1b7a3a'], ['Выезд', 'out', '#1f5f99']].map(([verb, key, color]) => {
      const ok = set.filter(s => ROUTES[s.route][key].includes(+n)), rest = set.filter(s => !ok.includes(s)); if (!ok.length) return null;
      const only = ranges(ok), except = 'все, кроме ' + ranges(rest);
      return { color, lines: wrapText(measure, `${verb} КПП №${n}${rest.length ? ': ' + (only.length <= except.length ? only : except) : ''}`, g.lw * W - 2 * pad) };
    }).filter(Boolean);
    if (!rows.length) return null;
    const w = Math.max(...rows.flatMap(r => r.lines.map(t => measure.measureText(t).width))) + 2 * pad, total = rows.reduce((s, r) => s + r.lines.length * line + pad, 0);
    const x = (g.x + g.lx) * W, mark = { x: g.x * W, y: g.y * H, w: g.w * W, h: g.h * H, color: rows[0].color }; let y = (g.y + g.ly) * H - (g.up ? total : 0);
    const cx = mark.x + mark.w / 2, cy = mark.y + mark.h / 2, near = (v, a, b) => Math.min(b, Math.max(a, v));
    const link = { x1: cx, y1: cy, x2: near(cx, x, x + w), y2: near(cy, y, y + total) };
    for (const r of rows) { Object.assign(r, { x, y, w, h: r.lines.length * line + pad }); y += r.h; }
    return { mark, link, rows, size, pad, line };
  }).filter(Boolean);
}
// Напечатанные на чертеже названия КПП: при выборе мест закрываем их белым (hide.fill) и восстанавливаем задетые линии (hide.lines).
function gateMasks(W, H) {
  const all = Object.values(D.plan.gates ?? {}).filter(g => g.hide), at = (g, list) => list.map((v, i) => i % 2 ? (g.y + v) * H : (g.x + v) * W);
  return { fill: all.flatMap(g => g.hide.fill.map(p => at(g, p))), lines: all.flatMap(g => g.hide.lines.map(p => at(g, p))), width: W * .00036 };
}
const listRows = () => {
  const kinds = ['guest', 'admin', 'free', 'unset', 'tenant', 'charge', 'disabled'];
  return spotGroups().sort((a, b) => kinds.indexOf(a.kind) - kinds.indexOf(b.kind) || sortName(a.name).localeCompare(sortName(b.name), 'ru'));
};
// Дата на плане в том же виде, что на чертеже: от "23" декабря 2026 г.
const planDate = () => { const [y, m, d] = D.today.split('-'); return `от "${d}" ${['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'][m - 1]} ${y} г.`; };
const dateSize = (w, h) => Math.min(h * .8, w / (planDate().length * .46)); // размер шрифта, при котором дата помещается в рамку
// Весь план с текущими местами и списком одним листом PDF. Рисуем картинку и вкладываем её в PDF, поэтому библиотеки не нужны.
// view: { set – подсвеченные места (null, если ничего не выбрано), spot, key – выбранное место и компания }
async function planPdf(img, colorOf, view) {
  const long = Math.max(img.naturalWidth, img.naturalHeight), k = Math.min(8000, Math.max(5000, long)) / long, W = Math.round(img.naturalWidth * k), H = Math.round(img.naturalHeight * k);
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const c = cv.getContext('2d'), font = (size, bold, face = '"Segoe UI",sans-serif') => { c.font = `${bold ? 600 : 400} ${size}px ${face}`; };
  c.fillStyle = '#fff'; c.fillRect(0, 0, W, H); c.drawImage(img, 0, 0, W, H);
  if (view.set) {
    const m = gateMasks(W, H), trace = p => { c.beginPath(); for (let i = 0; i < p.length; i += 2) c.lineTo(p[i], p[i + 1]); };
    for (const p of m.fill) { trace(p); c.fill(); }
    c.strokeStyle = '#000'; c.lineWidth = m.width; for (const p of m.lines) { trace(p); c.stroke(); }
  }
  const wrap = (text, width) => wrapText(c, text, width);
  const stamp = `Места по данным на ${dt(D.today)}`, l = D.plan.legend;
  c.textBaseline = 'middle';
  if (l) {
    const x = l.x * W, y = l.y * H, w = l.w * W, h = l.h * H; let size = W * .0078, rows, line;
    for (;; size *= .94) { // уменьшаем шрифт, пока список не поместится в рамку
      font(size); line = size * 1.25; const text = w - size * 6.6;
      rows = listRows().map(g => ({ g, name: wrap(g.name, text * .46), spots: wrap(byNote(g.list), text * .53) }));
      if (rows.reduce((sum, r) => sum + Math.max(r.name.length, r.spots.length) * line + size * .4, line * 1.6) <= h || size < W * .002) break;
    }
    c.fillStyle = '#fff'; c.fillRect(x, y, w, h);
    let at = y; const text = w - size * 6.6;
    rows.forEach((r, i) => {
      const mid = at + size * .2 + line / 2;
      if (r.g.key === view.key) { c.fillStyle = '#e6e9e4'; c.fillRect(x, at, w, Math.max(r.name.length, r.spots.length) * line + size * .4); }
      c.fillStyle = colorOf(r.g.kind); c.fillRect(x + size * 2.9, mid - size * .5, size * 2.2, size); c.strokeStyle = '#000'; c.lineWidth = W / 5000; c.strokeRect(x + size * 2.9, mid - size * .5, size * 2.2, size);
      c.fillStyle = '#000'; c.textAlign = 'left'; c.fillText(`${i + 1}.`, x + size * .3, mid);
      r.name.forEach((t, n) => c.fillText(t, x + size * 5.7, mid + n * line)); r.spots.forEach((t, n) => c.fillText(t, x + size * 6.3 + text * .47, mid + n * line));
      at += Math.max(r.name.length, r.spots.length) * line + size * .4;
    });
    font(size, true); c.fillText(stamp, x + size * .3, at + line * .9);
  } else { font(W * .008, true); c.textAlign = 'right'; const w = c.measureText(stamp).width; c.fillStyle = '#fff'; c.fillRect(W * .985 - w, H - W * .014, w, W * .012); c.fillStyle = '#000'; c.fillText(stamp, W * .985, H - W * .008); }
  if (D.plan.date_box) {
    const d = D.plan.date_box, x = d.x * W, y = d.y * H, w = d.w * W, h = d.h * H, size = dateSize(w, h);
    c.fillStyle = '#fff'; c.fillRect(x, y, w, h); c.fillStyle = '#000'; c.textAlign = 'left'; font(size, false, '"Times New Roman",serif');
    c.fillText(planDate(), x + size * .12, y + h / 2); c.fillRect(x + size * .12, y + h / 2 + size * .48, c.measureText(planDate()).width, size * .05);
  }
  c.textAlign = 'center'; c.strokeStyle = '#3b3f28'; c.lineWidth = W / 2500;
  for (const s of D.parking) {
    const x = s.x * W, y = s.y * H, w = s.w * W, h = s.h * H;
    const dim = view.set && !view.set.includes(s), on = s.id === view.spot;
    c.fillStyle = dim ? '#f7f8f5' : colorOf(s.kind); c.strokeStyle = dim ? '#c9cec3' : on ? '#000' : '#3b3f28'; c.lineWidth = on ? W / 900 : W / 2500; c.fillRect(x, y, w, h); c.strokeRect(x, y, w, h);
    c.fillStyle = dim ? '#8b9184' : '#000'; font(Math.min(h * .62, W * .0052, w / (s.code.length * .58 + .3)), false, 'Bahnschrift,"Segoe UI",sans-serif'); c.fillText(s.code, x + w / 2, y + h / 2);
  }
  for (const g of view.set ? gateLabels(W, H, view.set) : []) {
    c.strokeStyle = g.mark.color; c.lineWidth = W / 1000; c.beginPath(); c.moveTo(g.link.x1, g.link.y1); c.lineTo(g.link.x2, g.link.y2); c.stroke(); c.lineWidth = W / 500; c.strokeRect(g.mark.x, g.mark.y, g.mark.w, g.mark.h);
    c.textAlign = 'left'; font(g.size, true, GATE_FONT);
    for (const r of g.rows) { c.fillStyle = r.color; c.fillRect(r.x, r.y, r.w, r.h); c.fillStyle = '#fff'; r.lines.forEach((t, i) => c.fillText(t, r.x + g.pad, r.y + g.pad / 2 + g.line * (i + .5))); }
  }
  const jpg = new Uint8Array(await (await new Promise(r => cv.toBlob(r, 'image/jpeg', .93))).arrayBuffer());
  // Длинная сторона листа как у A3 (420 мм), короткая по пропорциям плана.
  const pt = 1190.55 / Math.max(W, H), pw = (W * pt).toFixed(2), ph = (H * pt).toFixed(2), draw = `q ${pw} 0 0 ${ph} 0 0 cm /P Do Q`;
  const objs = [['<</Type/Catalog/Pages 2 0 R>>'], ['<</Type/Pages/Kids[3 0 R]/Count 1>>'], [`<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${pw} ${ph}]/Resources<</XObject<</P 4 0 R>>>>/Contents 5 0 R>>`],
    [`<</Type/XObject/Subtype/Image/Width ${W}/Height ${H}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${jpg.length}>>\nstream\n`, jpg, '\nendstream'], [`<</Length ${draw.length}>>\nstream\n${draw}\nendstream`]];
  const parts = ['%PDF-1.4\n'], offsets = []; let size = parts[0].length;
  const put = p => { parts.push(p); size += p.length; };
  objs.forEach((o, i) => { offsets.push(size); put(`${i + 1} 0 obj\n`); o.forEach(put); put('\nendobj\n'); });
  const xref = size; put(`xref\n0 6\n0000000000 65535 f \n${offsets.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
let park = { spot: null, group: null, view: null, plan: null, arrange: false }; // выбранное место, группа, видимая часть плана, режим расстановки
function parkingPage(tenantId) {
  const main = $('main');
  if (tenantId) { Object.assign(park, { group: null, spot: spotsOf(tenantId)[0]?.id ?? null, arrange: false }); history.replaceState(null, '', '#/parking'); }
  if (!canEdit()) park.arrange = false;
  const upload = `<label class="btn ${D.plan ? '' : 'main'}" tabindex="0">${D.plan ? 'Заменить план' : 'Загрузить план'}<input type="file" id="file" accept=".pdf,.png,.jpg,.jpeg" hidden></label>`;
  const count = k => D.parking.filter(s => s.kind === k).length;
  main.innerHTML = `<div class="bar"><h1>Парковка</h1><input class="search" type="search" placeholder="Номер места, компания" aria-label="Поиск">${D.plan ? '<button class="btn" id="pdf" disabled>Сохранить в PDF</button>' : ''}${canEdit() ? `${D.plan ? `<button class="btn" id="arr" aria-pressed="${park.arrange}">${park.arrange ? 'Закончить расстановку' : 'Расставить места'}</button>` : ''}${upload}` : ''}</div>
    <p class="err" id="planerr" role="alert" style="margin:0 0 14px"></p>
    ${!D.plan ? `<section class="panel"><p class="empty">План парковки ещё не загружен. ${canEdit() ? 'Подойдёт PDF, PNG или JPG.' : ''}</p></section>` : `<div class="park"><section aria-label="План парковки"><div class="plan ${park.arrange ? 'arrange' : ''}"><svg><image href="/api/parking/plan?v=${D.plan.id}"></image><g id="masks"></g><g id="live"></g><g id="spots"></g><g id="gates"></g></svg>
      <div class="zoom"><button class="btn" data-z="in" aria-label="Увеличить">+</button><button class="btn" data-z="out" aria-label="Уменьшить">−</button><button class="btn" data-z="fit">Места</button><button class="btn" data-z="all">Весь план</button></div></div>
      <div class="legend">${Object.entries(KIND).filter(([k]) => count(k)).map(([k, n]) => `<span><i class="spot-${k}"></i>${k === 'tenant' ? 'Арендаторы' : n}: ${count(k)}</span>`).join('')}</div></section><div id="side"></div></div>`}`;
  if ($('#file')) {
    $('#file').onchange = async e => {
      const f = e.target.files[0]; if (!f) return;
      $('#planerr').textContent = ''; toast('Загружаю план, это займёт несколько секунд');
      try {
        const r = await fetch('/api/parking/plan', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }), j = await r.json();
        if (!r.ok) throw new Error(j.error);
        park.view = null; await refresh('План загружен. Проверьте, что места на нём совпадают');
      } catch (x) { if ($('#planerr')) $('#planerr').textContent = x.message; }
    };
    $('#file').parentElement.onkeydown = e => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); $('#file').click(); } };
  }
  if (!D.plan) return;
  if ($('#arr')) $('#arr').onclick = () => { park.arrange = !park.arrange; park.group = null; parkingPage(); };

  const svg = $('.plan svg'), layer = $('#spots', svg), live = $('#live', svg), gates = $('#gates', svg), masks = $('#masks', svg), pic = $('image', svg); let W = 0, H = 0, find = '';
  const chosen = () => D.parking.find(s => s.id === park.spot);
  const lit = s => find ? fold(s.code) === find || find.length > 1 && fold(holderName(s)).includes(find) : park.group ? holderKey(s) === park.group : park.spot && !park.arrange ? holderKey(s) === holderKey(chosen()) && s.kind === 'tenant' || s.id === park.spot : true;
  // Подсвеченные места, если что-то выбрано или найдено поиском.
  const active = () => { const set = !park.arrange && (find || park.group || park.spot) ? D.parking.filter(lit) : []; return set.length ? set : null; };
  const activeKey = () => park.arrange ? null : park.group ?? (chosen()?.kind === 'tenant' ? holderKey(chosen()) : null);
  const paintGates = () => {
    const m = active() && gateMasks(W, H);
    masks.innerHTML = !m ? '' : m.fill.map(p => `<polygon points="${p}" fill="#fff"></polygon>`).join('') + m.lines.map(p => `<polyline points="${p}" fill="none" stroke="#000" stroke-width="${m.width}"></polyline>`).join('');
    if (park.arrange) { gates.innerHTML = Object.entries(D.plan.gates ?? {}).map(([n, g]) => `<g data-box="gate ${n}"><rect class="gatemark" x="${g.x * W}" y="${g.y * H}" width="${g.w * W}" height="${g.h * H}"></rect><text class="gatename" x="${(g.x + g.w / 2) * W}" y="${(g.y + g.h) * H + W * .005}" font-size="${W * .006}">КПП №${n}</text></g>`).join(''); return; }
    const set = active(); gates.innerHTML = !set ? '' : gateLabels(W, H, set).map(g => `<g class="gate" font-size="${g.size}"><line x1="${g.link.x1}" y1="${g.link.y1}" x2="${g.link.x2}" y2="${g.link.y2}" stroke="${g.mark.color}" stroke-width="${W / 1000}"></line><rect x="${g.mark.x}" y="${g.mark.y}" width="${g.mark.w}" height="${g.mark.h}" fill="none" stroke="${g.mark.color}" stroke-width="${W / 500}"></rect>${g.rows.map(r => `<rect x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" fill="${r.color}"></rect>${r.lines.map((t, i) => `<text x="${r.x + g.pad}" y="${r.y + g.pad / 2 + g.line * (i + .5)}">${esc(t)}</text>`).join('')}`).join('')}</g>`).join('');
  };
  const boxOf = name => name?.startsWith('gate ') ? D.plan.gates[name.slice(5)] : D.plan[name];
  const setView = v => { park.view = v; svg.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`); };
  const fit = () => {
    if (!D.parking.length) return setView({ x: 0, y: 0, w: W, h: H });
    const x0 = Math.min(...D.parking.map(s => s.x)) * W, y0 = Math.min(...D.parking.map(s => s.y)) * H, x1 = Math.max(...D.parking.map(s => s.x + s.w)) * W, y1 = Math.max(...D.parking.map(s => s.y + s.h)) * H, m = W * .012, tags = Object.values(D.plan.gates ?? {}).map(g => (g.y + g.ly + (g.up ? -.04 : .04)) * H);
    const top = Math.min(y0, ...tags), low = Math.max(y1, ...tags); setView({ x: x0 - m, y: top - m, w: x1 - x0 + 2 * m, h: low - top + 2 * m }); // вместе с подписями у КПП
  };
  const zoomAt = (k, p) => { const v = park.view, w = Math.min(W * 1.4, Math.max(W / 40, v.w * k)), r = w / v.w; p ??= { x: v.x + v.w / 2, y: v.y + v.h / 2 }; setView({ x: p.x - (p.x - v.x) * r, y: p.y - (p.y - v.y) * r, w, h: v.h * r }); };
  const at = e => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());
  // Живой список закрывает напечатанный на чертеже: тот – часть картинки и не меняется.
  const paintList = () => {
    const l = D.plan.legend, d = D.plan.date_box;
    const grip = b => park.arrange ? `<rect class="grip" x="${(b.x + b.w) * W - W * .004}" y="${(b.y + b.h) * H - W * .004}" width="${W * .008}" height="${W * .008}"></rect>` : '';
    const size = d && dateSize(d.w * W, d.h * H);
    const date = d ? `<g data-box="date_box"><rect class="datebox" x="${d.x * W}" y="${d.y * H}" width="${d.w * W}" height="${d.h * H}"></rect><text class="plandate" x="${d.x * W + size * .12}" y="${(d.y + d.h / 2) * H}" font-size="${size}">${esc(planDate())}</text>${grip(d)}</g>` : '';
    if (!l) { live.innerHTML = date; return; }
    const rows = listRows();
    live.innerHTML = `${date}<g data-box="legend"><foreignObject x="${l.x * W}" y="${l.y * H}" width="${l.w * W}" height="${l.h * H}"><div class="livelist">${rows.map((g, i) => `<div class="row ${activeKey() === g.key ? 'sel' : ''}" data-g="${esc(g.key)}"><span>${i + 1}.</span><i class="spot-${g.kind}"></i><span>${esc(g.name)}</span><span>${esc(byNote(g.list))}</span></div>`).join('')}</div></foreignObject>${grip(l)}</g>`;
    const box = $('.livelist', live); let font = W * .0078; // уменьшаем шрифт, пока список не поместится в рамку
    do { box.style.fontSize = font + 'px'; font *= .94; } while (box.scrollHeight > l.h * H + 1 && font > W * .002);
  };
  const paint = () => {
    paintList(); paintGates();
    layer.innerHTML = D.parking.map(s => {
      const x = s.x * W, y = s.y * H, w = s.w * W, h = s.h * H, size = Math.min(h * .62, W * .0052, w / (s.code.length * .58 + .3));
      return `<g class="spot ${lit(s) ? '' : 'dim'} ${s.id === park.spot ? 'on' : ''}" data-id="${s.id}"><title>${esc(s.code)}: ${esc(holderName(s))}</title><rect class="spot-${s.kind}" x="${x}" y="${y}" width="${w}" height="${h}"></rect><text x="${x + w / 2}" y="${y + h / 2}" font-size="${size}">${esc(s.code)}</text>${park.arrange && s.id === park.spot ? `<rect class="grip" x="${x + w - W * .003}" y="${y + h - W * .003}" width="${W * .006}" height="${W * .006}"></rect>` : ''}</g>`;
    }).join('');
  };
  const pick = id => { park.spot = id; park.group = null; find = $('.search').value = ''; paint(); side(); };
  const img = new Image();
  img.onload = () => { if (!svg.isConnected) return; W = img.naturalWidth; H = img.naturalHeight; pic.setAttribute('width', W); pic.setAttribute('height', H); if (park.view && park.plan === D.plan.id) setView(park.view); else fit(); park.plan = D.plan.id; paint(); $('#pdf').disabled = false; };
  img.onerror = () => { if (svg.isConnected) $('#planerr').textContent = 'План не открылся. Загрузите его ещё раз.'; };
  img.src = `/api/parking/plan?v=${D.plan.id}`;

  $('#pdf').onclick = async e => {
    const b = e.currentTarget, set = active(), who = set && new Set(set.map(holderKey)).size === 1 ? ' ' + (set[0].kind === 'tenant' ? holderName(set[0]) : set.length === 1 ? 'место ' + set[0].code : KIND[set[0].kind]) : ''; b.disabled = true; b.textContent = 'Готовлю PDF';
    try {
      const url = URL.createObjectURL(await planPdf(img, k => getComputedStyle($('.legend .spot-' + k)).backgroundColor, { set, spot: set && park.spot, key: set && activeKey() })), a = document.createElement('a');
      a.href = url; a.download = `Парковка KEN DALA${who} ${dt(D.today)}.pdf`.replace(/[\\/:*?"<>|]/g, ''); a.click(); setTimeout(() => URL.revokeObjectURL(url), 60e3); toast('План сохранён в PDF');
    } catch (x) { console.error(x); toast('Не удалось создать PDF. Попробуйте ещё раз.'); }
    b.disabled = false; b.textContent = 'Сохранить в PDF';
  };
  $('.zoom').onclick = e => { const z = e.target.dataset.z; if (!z || !W) return; z === 'in' ? zoomAt(.7) : z === 'out' ? zoomAt(1 / .7) : z === 'fit' ? fit() : setView({ x: 0, y: 0, w: W, h: H }); };
  svg.addEventListener('wheel', e => { if (!W) return; e.preventDefault(); zoomAt(e.deltaY > 0 ? 1.18 : 1 / 1.18, at(e)); }, { passive: false });
  let drag = null;
  svg.onpointerdown = e => {
    if (!W || e.button) return;
    const id = +e.target.closest('.spot')?.dataset.id, box = park.arrange ? e.target.closest('[data-box]')?.dataset.box : undefined, s = D.parking.find(s => s.id === id) ?? boxOf(box), p = at(e);
    drag = { s, p, box, g: e.target.closest('[data-g]')?.dataset.g, cx: e.clientX, cy: e.clientY, moved: false, grip: e.target.classList.contains('grip'), from: s && { ...s }, view: { ...park.view }, m: svg.getScreenCTM().inverse() };
    svg.setPointerCapture(e.pointerId);
  };
  svg.onpointermove = e => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.cx, e.clientY - drag.cy) < 4) return;
    drag.moved = true;
    const dx = (e.clientX - drag.cx) * drag.m.a, dy = (e.clientY - drag.cy) * drag.m.d, { s, from } = drag;
    if (!park.arrange || !s) return setView({ ...drag.view, x: drag.view.x - dx, y: drag.view.y - dy });
    const lim = (v, a, b) => Math.min(b, Math.max(a, v));
    if (drag.grip) { s.w = lim(from.w + dx / W, .003, 1 - s.x); s.h = lim(from.h + dy / H, .003, 1 - s.y); }
    else { s.x = lim(from.x + dx / W, 0, 1 - s.w); s.y = lim(from.y + dy / H, 0, 1 - s.h); }
    paint();
  };
  svg.onpointercancel = () => { if (drag?.moved && drag.s && park.arrange) Object.assign(drag.s, drag.from); drag = null; paint(); };
  svg.onpointerup = async () => {
    const d = drag; drag = null; if (!d) return;
    if (!d.moved && d.g) { if (!park.arrange) { const g = park.group === d.g ? null : d.g; pick(null); park.group = g; paint(); side(); } return; }
    if (!d.moved) return d.box || pick(d.s?.id ?? null);
    if (!park.arrange || !d.s) return;
    if (!d.box) { park.spot = d.s.id; paint(); side(); }
    try { d.box?.startsWith('gate ') ? await api('PUT', '/parking/gates', { gate: d.box.slice(5), x: d.s.x, y: d.s.y }) : await api('PUT', d.box ? `/parking/${d.box}` : `/parking/spots/${d.s.id}`, d.s); } catch (x) { Object.assign(d.s, d.from); if (svg.isConnected) paint(); toast(x.message); }
  };

  function side() {
    const el = $('#side'), s = chosen();
    if (park.arrange) return arrangeSide(el, s);
    if (s) {
      const t = s.tenant_id && tenantOf(s.tenant_id), mine = D.parking.filter(x => holderKey(x) === holderKey(s)), f = (n, v) => v ? `<div><dt>${n}</dt><dd>${v}</dd></div>` : '';
      const cs = t ? contractsOf(t.id).filter(c => !c.terminated_at && !c.done) : [], seats = t ? [...new Set([...cs.flatMap(c => c.premises), ...seatsOf(t.id)])] : [];
      el.innerHTML = `<section class="panel"><header><h2>Место ${esc(s.code)}</h2><button class="btn" id="unpick">Закрыть</button></header>
        ${t ? `<h3>${esc(t.name)}</h3>` : s.kind === 'tenant' ? `<h3>${esc(s.holder)}</h3><p class="hint">Этой компании нет в списке арендаторов.</p>` : `<p class="kind"><i class="spot-${s.kind}"></i>${KIND[s.kind]}</p>`}
        <dl class="facts" style="margin-top:14px">${t ? f('Помещения', places(seats).map(esc).join('<br>')) + f('Договор', cs.length ? cs.map(c => `${esc(c.number)}, до ${dt(c.date_end)}`).join('<br>') : 'не внесён') + f('Контактное лицо', esc(t.contact)) + f('Телефон', esc(t.phone)) + f('Почта', esc(t.email)) : ''}${f('Въезд', gateList(ROUTES[s.route].in))}${f('Выезд', gateList(ROUTES[s.route].out))}${s.kind === 'tenant' ? f('Все места', `${esc(ranges(mine))} <span class="hint">(${mine.length})</span>`) : ''}${f('Примечание к месту', esc(s.note))}</dl>${s.kind === 'tenant' ? routesOf(mine).filter(r => !r.spots.includes(s)).map(r => `<p class="notice" style="margin:14px 0 0">Для мест ${esc(ranges(r.spots))} правила другие: въезд ${r.in}, выезд ${r.out}.</p>`).join('') : ''}
        <div class="acts">${t ? `<a class="btn main" href="#/tenant/${t.id}">Открыть карточку</a>` : ''}${canEdit() ? `<button class="btn" id="assign">${s.kind === 'free' || s.kind === 'unset' ? 'Назначить место' : 'Изменить'}</button>${s.kind === 'tenant' ? '<button class="btn danger" id="release">Убрать с парковки</button>' : ''}` : ''}</div></section>`;
      $('#unpick').onclick = () => pick(null); if ($('#assign')) $('#assign').onclick = () => assignModal(s);
      if ($('#release')) $('#release').onclick = () => releaseModal({ name: holderName(s), list: mine });
      return;
    }
    const groups = spotGroups(), order = Object.keys(KIND);
    const pri = g => ['unset', 'free'].includes(g.kind) ? 0 : g.kind === 'tenant' ? 1 : 2;
    const shown = groups.filter(g => !find || g.list.some(lit)).sort((a, b) => pri(a) - pri(b) || order.indexOf(a.kind) - order.indexOf(b.kind) || sortName(a.name).localeCompare(sortName(b.name), 'ru'));
    el.innerHTML = `<section class="panel"><header><h2>Кто где стоит</h2>${canEdit() && D.parking.length ? '<button class="btn main" id="addco">Добавить арендатора</button>' : ''}</header><p class="hint">Нажмите на место, чтобы увидеть карточку. Нажмите на компанию, чтобы выделить её места.</p>${shown.length ? `<table style="margin-top:8px"><tbody>${shown.map(g => `<tr class="${park.group === g.key ? 'sel' : ''}"><td><button class="link" data-g="${esc(g.key)}" aria-pressed="${park.group === g.key}">${esc(g.name)}</button><span class="sub">${esc(ranges(g.list))}</span>${park.group === g.key ? routesOf(g.list).map((r, i, all) => `<span class="sub">${all.length > 1 ? `<strong>${esc(ranges(r.spots))}:</strong> ` : ''}въезд ${r.in}; выезд ${r.out}</span>`).join('') : ''}</td><td class="n">${g.list.length}${canEdit() && g.kind === 'tenant' ? `<br><button class="link" data-off="${esc(g.key)}" aria-label="Убрать с парковки: ${esc(g.name)}">Убрать</button>` : ''}</td></tr>`).join('')}</tbody></table>` : `<p class="empty">${D.parking.length ? 'Ничего не найдено. Измените запрос.' : 'Мест на плане пока нет.'}</p>`}</section>`;
    if ($('#addco')) $('#addco').onclick = () => assignModal();
    $$('[data-off]', el).forEach(b => b.onclick = () => releaseModal(groups.find(g => g.key === b.dataset.off)));
    $$('[data-g]', el).forEach(b => b.onclick = () => { park.group = park.group === b.dataset.g ? null : b.dataset.g; paint(); side(); });
  }
  function arrangeSide(el, s) {
    el.innerHTML = `<section class="panel"><header><h2>Расстановка мест</h2></header><p>Перетащите место мышью, чтобы сдвинуть. Чтобы изменить размер, выберите место и потяните за его правый нижний угол. Изменения сохраняются сразу.</p><div class="acts"><button class="btn main" id="addspot">Добавить место</button><button class="btn" id="list">${D.plan.legend ? 'Убрать список с плана' : 'Показать список на плане'}</button><button class="btn" id="date">${D.plan.date_box ? 'Убрать дату с плана' : 'Показать дату на плане'}</button></div>
      <p class="hint" style="margin-top:10px">Список и дата на плане обновляются сами и закрывают собой напечатанные. Их тоже можно сдвинуть и растянуть за угол. Отметки КПП сдвигаются вместе со своими подписями.</p>
      ${s ? `<form style="margin-top:22px"><h3>Место ${esc(s.code)}</h3><div class="grid" style="margin-top:10px">${inp('code', 'Номер места', s.code, 'required maxlength="12"')}${sel('route', 'Въезд и выезд', Object.fromEntries(Object.entries(ROUTES).map(([k, r]) => [k, `Въезд ${gateList(r.in)}, выезд ${gateList(r.out)}`])), s.route)}</div><p class="err" role="alert"></p><div class="acts"><button class="btn main">Сохранить место</button><button type="button" class="btn danger" id="delspot">Удалить место</button></div></form>` : ''}</section>`;
    for (const [id, field, w, h] of [['list', 'legend', .3, .4], ['date', 'date_box', .107, .02]]) $('#' + id).onclick = async () => {
      const c = park.view, x = Math.min(.7, Math.max(0, (c.x + c.w * .5) / W)), y = Math.min(.6, Math.max(0, (c.y + c.h * .2) / H));
      try { await api('PUT', `/parking/${field}`, D.plan[field] ? { off: true } : { x, y, w, h }); await refresh(); } catch (e) { toast(e.message); }
    };
    $('#addspot').onclick = () => modal('Новое место', `<div class="grid">${inp('code', 'Номер места', '', 'required maxlength="12"')}</div><p class="hint" style="margin-top:10px">Место появится посередине видимой части плана, перетащите его куда нужно.</p>`, 'Добавить место', async v => {
      const w = s?.w ?? D.parking[0]?.w ?? .02, h = s?.h ?? D.parking[0]?.h ?? .02, lim = (x, b) => Math.min(b, Math.max(0, x)), c = park.view;
      park.spot = (await api('POST', '/parking/spots', { code: v.code, route: s?.route ?? 2, w, h, x: lim((c.x + c.w / 2) / W - w / 2, 1 - w), y: lim((c.y + c.h / 2) / H - h / 2, 1 - h) })).id; return 'Место добавлено';
    });
    if (!s) return;
    onSubmit($('form', el), async v => { await api('PUT', `/parking/spots/${s.id}`, { ...s, code: v.code, route: +v.route }); await refresh('Место сохранено'); });
    $('#delspot').onclick = () => modal('Удалить место', `<p>Место ${esc(s.code)} исчезнет с плана. Отменить удаление нельзя.</p>`, 'Удалить', async () => { await api('DELETE', `/parking/spots/${s.id}`); park.spot = null; return 'Место удалено'; });
  }
  $('.search').oninput = e => { find = fold(e.target.value); park.spot = park.group = null; const one = D.parking.find(s => fold(s.code) === find); if (one) { park.spot = one.id; find = ''; } paint(); side(); };
  if (park.spot && !chosen()) park.spot = null;
  side();
}
function releaseModal(g) { // компания уходит с парковки, карточка арендатора не меняется
  modal('Убрать с парковки', `<p>${esc(g.name)}: освободятся места ${esc(ranges(g.list))}.</p><p class="hint" style="margin-top:8px">Карточка и договоры арендатора не изменятся. Чтобы освободить только часть мест, выберите место на плане и нажмите «Изменить».</p>`, 'Освободить места', async () => {
    await api('PUT', '/parking/assign', { ids: g.list.map(s => s.id), opened: g.list[0].id, kind: 'free' }); park.spot = park.group = null; return 'Места освобождены';
  });
}
function assignModal(s) { // без s: добавить компанию на парковку
  const free = D.parking.filter(x => x.kind === 'free'); s ??= { code: '', kind: 'tenant', holder: '', note: '' };
  const list = D.tenants.filter(t => !t.archived_at).sort((a, b) => sortName(a.name).localeCompare(sortName(b.name), 'ru'));
  modal(s.id ? `Место ${esc(s.code)}` : 'Добавить арендатора на парковку', `<div class="grid">${inp('codes', 'Места', s.code, 'required', 'wide')}${sel('kind', 'Чьё место', KIND, s.kind === 'free' || s.kind === 'unset' ? 'tenant' : s.kind)}</div><p class="hint" style="margin-top:6px">Можно указать сразу несколько: 10-28, 114.${free.length ? ` Свободны: ${esc(ranges(free))}.` : ' Свободных мест нет.'}</p>
    <fieldset id="who"><div class="grid">${sel('tenant_id', 'Арендатор', { '': s.id ? 'Нет в списке' : 'Выберите или впишите название', ...Object.fromEntries(list.map(t => [' ' + t.id, esc(t.name)])) }, s.tenant_id ? ' ' + s.tenant_id : '')}${inp('holder', 'Название, если нет в списке', s.holder)}</div></fieldset>
    <fieldset><div class="grid">${inp('note', 'Примечание', s.note, '', 'wide')}</div></fieldset>`, 'Сохранить', async v => {
    await api('PUT', '/parking/assign', { ids: parseSpots(v.codes).map(x => x.id), opened: s.id, kind: v.kind, tenant_id: v.tenant_id?.trim(), holder: v.holder, note: v.note }); return 'Места сохранены';
  }, root => {
    const kind = $('[name=kind]', root), t = $('[name=tenant_id]', root), sync = () => { $('#who', root).hidden = $('#who', root).disabled = kind.value !== 'tenant'; $('[name=holder]', root).closest('label').hidden = !!t.value; };
    kind.onchange = t.onchange = sync; sync();
  });
}

// ---------- доступ ----------
async function usersPage() {
  const main = $('main');
  if (me.role !== 'admin') { main.innerHTML = '<p class="empty">Раздел доступен только администратору.</p>'; return; }
  let r; try { r = await api('GET', '/users'); } catch (e) { main.innerHTML = `<p class="err">${esc(e.message)}</p>`; return; }
  main.innerHTML = `<div class="bar"><h1>Доступ к сайту</h1><button class="btn main" id="addu">Добавить учётную запись</button></div><div class="two"><section class="panel"><header><h2>Учётные записи</h2></header><div class="scroll"><table><thead><tr><th>Имя</th><th>Логин</th><th>Права</th><th></th></tr></thead><tbody>${r.users.map(u => `<tr><td>${esc(u.name)}</td><td>${esc(u.login)}</td><td>${ROLE[u.role]}${u.active ? '' : '<span class="sub">отключена</span>'}</td><td><button class="link" data-u="${u.id}">Изменить</button> ${u.id === me.id ? '' : `<button class="link" data-d="${u.id}">Удалить</button>`}</td></tr>`).join('')}</tbody></table></div></section>
    <section class="panel"><header><h2>Последние действия</h2></header><table><tbody>${r.audit.map(a => `<tr><td>${esc(a.action)}<span class="sub">${esc(a.user_name)}, ${new Date(a.at).toLocaleString('ru-RU', { dateStyle: 'short', timeStyle: 'short' })}</span></td></tr>`).join('')}</tbody></table></section></div>`;
  const form = u => modal(u ? 'Учётная запись' : 'Новая учётная запись', `<div class="grid">${inp('name', 'Имя', u?.name, 'required')}${inp('login', 'Логин', u?.login, 'required autocomplete="off"')}${sel('role', 'Права', ROLE, u?.role ?? 'viewer')}${inp('password', u ? 'Новый пароль, если нужно сменить' : 'Пароль, от 10 знаков', '', `type="password" autocomplete="new-password" ${u ? '' : 'required'}`)}</div>${u ? `<label class="check" style="margin-top:12px"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}>Вход разрешён</label>` : ''}<p class="hint" style="margin-top:12px">Редактор ведёт арендаторов, договоры и помещения. Учётными записями управляет только администратор.</p>`, u ? 'Сохранить' : 'Добавить', async v => { await api(u ? 'PUT' : 'POST', '/users' + (u ? '/' + u.id : ''), v); me = (await api('GET', '/session')).user; return 'Учётная запись сохранена'; });
  $('#addu').onclick = () => form();
  $$('[data-u]').forEach(b => b.onclick = () => form(r.users.find(u => u.id === +b.dataset.u)));
  $$('[data-d]').forEach(b => b.onclick = () => { const u = r.users.find(u => u.id === +b.dataset.d); modal('Удалить учётную запись', `<p>${esc(u.name)} (${esc(u.login)}) больше не сможет войти. Отменить удаление нельзя.</p>`, 'Удалить', async () => { await api('DELETE', `/users/${u.id}`); return 'Учётная запись удалена'; }); });
}
boot();
