const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const app = $('#app'), dlg = $('#dlg');
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const LOGO = '<svg viewBox="0 0 76 58" fill="currentColor" aria-hidden="true"><g transform="translate(0,58) scale(0.1,-0.1)"><path d="M135 400 l-130 -130 133 -133 132 -132 130 130 130 130 -133 133 -132 132 -130 -130z"/><path d="M427 492 l-37 -38 90 -89 c50 -49 90 -94 90 -100 0 -5 -41 -50 -90 -100 l-90 -91 35 -34 35 -34 133 132 132 132 -130 130 -131 130 -37 -38z"/></g></svg>';
const CAT = { main: 'Основные площади', mini: 'Мини-офисы', maxi: 'Макси-офисы', infinite: 'Infinite Space', hub: 'KEN DALA HUB', conference: 'Конференц-зал', fitness: 'Фитнес-центр', restaurant: 'Ресторан', own: 'Администрация БЦ', other: 'Прочее' };
const ROLE = { admin: 'Администратор', editor: 'Редактор', viewer: 'Только просмотр' };
const BLOCK = { A: 'Блок A', B: 'Блок B', AB: 'Блоки A и B', C: 'Блок C' };
const ST = { ok: 'Действует', soon: 'Скоро истекает', late: 'Срок истёк', next: 'Ещё не начался', off: 'Расторгнут', nodoc: 'Договор не внесён', own: 'Администрация БЦ', free: 'Свободно' };
const MONTHS = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const SOON = 90;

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
const status = c => c.terminated_at ? 'off' : c.date_start > D.today ? 'next' : c.date_end < D.today ? 'late' : daysTo(c.date_end) <= SOON ? 'soon' : 'ok';
const running = c => ['ok', 'soon'].includes(status(c));
const rentAt = (c, day) => c.steps.findLast(s => s.date_from <= day)?.amount ?? 0;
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
  const c = D.contracts.filter(c => !c.terminated_at && c.premises.includes(p.id)).sort((a, b) => RANK.indexOf(status(a)) - RANK.indexOf(status(b)) || b.date_end.localeCompare(a.date_end))[0];
  const seat = D.placements.map(x => x.premise_id === p.id && tenantOf(x.tenant_id)).find(t => t && !t.archived_at);
  if (seat && (!c || status(c) !== 'ok' && status(c) !== 'soon')) return { st: 'nodoc', t: seat };
  return c ? { st: status(c), c, t: tenantOf(c.tenant_id) } : { st: p.category === 'own' ? 'own' : 'free' };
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
const load = async () => { D = await api('GET', '/data'); D.all = D.premises; D.premises = D.all.filter(p => !p.retired); };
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
  const nav = [['', 'Здание'], ['tenants', 'Арендаторы'], ['premises', 'Помещения'], ['archive', 'Архив'], ...(me.role === 'admin' ? [['users', 'Доступ']] : [])];
  app.innerHTML = `<header class="top"><a class="brand" href="#/">${LOGO}KEN DALA</a><nav aria-label="Разделы">${nav.map(([k, n]) => `<a href="#/${k}" ${k === (page === 'tenant' ? 'tenants' : page) ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>
    <div class="me"><span>${esc(me.name)}</span><button id="out">Выйти</button></div></header><main></main>`;
  $('#out').onclick = async () => { try { await api('POST', '/logout', {}); } finally { me = null; boot(); } };
  const pages = { '': building, tenants: () => tenantList(false), archive: () => tenantList(true), premises: premisesPage, users: usersPage, tenant: () => id === 'new' ? tenantNew() : tenantPage(+id) };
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
        ${ps.length ? `<div class="scroll"><table><thead><tr><th>Помещение</th><th>Арендатор</th><th>Договор до</th></tr></thead><tbody>${ps.map(p => { const u = uses.get(p.id); return `<tr><td>${esc(p.code)}<span class="sub">${esc(p.name)}${p.area ? `, ${p.area} м²` : ''}</span></td><td>${u.t ? `<a href="#/tenant/${u.t.id}">${esc(u.t.name)}</a>` : `<span class="st ${u.st}">${ST[u.st]}</span>`}</td><td>${u.st === 'nodoc' ? '<span class="st nodoc">не внесён</span>' : u.c ? `<span class="st ${u.st}">${dt(u.c.date_end)}</span>` : ''}</td></tr>`; }).join('')}</tbody></table></div>` : `<p class="empty">Помещения этого этажа ещё не внесены. ${canEdit() ? 'Их можно добавить в разделе <a href="#/premises">Помещения</a>.' : ''}</p>`}${zoneText || (canEdit() && zoneCat) ? `<p style="margin-top:14px;white-space:pre-line"><strong>Ресепшн:</strong> ${esc(zoneText) || 'не указан'}</p>${canEdit() ? '<button class="link" id="zone">Изменить контакты</button>' : ''}` : ''}</section>`;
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
  const placesOf = t => [...new Set([...contractsOf(t.id).filter(c => arch || !c.terminated_at).flatMap(c => c.premises), ...seatsOf(t.id)])].sort((a, b) => order.get(a) - order.get(b));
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
        const cs = contractsOf(t.id), a = cs.filter(c => !c.terminated_at), act = a.filter(running), first = [...a].sort((x, y) => x.date_end.localeCompare(y.date_end))[0];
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

function tenantPage(id) {
  const main = $('main'), t = tenantOf(id);
  if (!t) { main.innerHTML = '<p class="empty">Арендатор не найден. <a href="#/tenants">К списку</a></p>'; return; }
  const cs = contractsOf(id), seats = seatsOf(id), y = +D.today.slice(0, 4), arch = !!t.archived_at, edit = canEdit() && !arch;
  const f = (n, v) => `<div><dt>${n}</dt><dd>${esc(v) || 'Не указано'}</dd></div>`;
  const sums = MONTHS.map((_, m) => cs.reduce((s, c) => s + accrual(c, y, m), 0));
  main.innerHTML = `<div class="bar"><h1>${esc(t.name)}</h1>${edit ? '<button class="btn" id="edit">Изменить карточку</button><button class="btn danger" id="arch">Расторгнуть и в архив</button>' : arch && canEdit() ? '<button class="btn" id="restore">Вернуть из архива</button>' : ''}</div>
    ${arch ? `<div class="notice">В архиве с ${dt(t.archived_at)}. ${esc(t.archive_reason)}</div>` : ''}
    <div class="two"><div>
      <section class="panel"><header><h2>Договоры</h2>${edit ? '<button class="btn" id="addc">Добавить договор</button>' : ''}</header>
      ${seats.length || edit ? `<div style="padding:0 0 14px"><div class="bar" style="margin:0 0 4px"><h3 style="flex:1">Размещение без договора</h3>${edit ? '<button class="link" id="seats">Изменить размещение</button>' : ''}</div>${seats.length ? places(seats).map(esc).join('<br>') + `<p class="hint">${arch ? 'Помещения, которые арендатор занимал.' : 'Внесите договор, и эти помещения перейдут в него.'}</p>` : '<p class="hint">Нет.</p>'}</div>` : ''}
      ${cs.length ? cs.map(c => `<div style="padding:12px 0;border-top:1px solid var(--line)"><header class="bar" style="margin:0 0 10px"><h3 style="flex:1">Договор ${esc(c.number)}</h3>${stTag(status(c))}${edit && !c.terminated_at ? `<button class="link" data-edit="${c.id}">Изменить</button><button class="link" data-end="${c.id}">Расторгнуть</button>` : ''}</header>
        <dl class="facts">${f('Срок', `${dt(c.date_start)} – ${dt(c.date_end)}`)}${c.terminated_at ? f('Расторгнут', dt(c.terminated_at)) : ''}<div style="grid-column:1/-1"><dt>Помещения${areaOf(c.premises) && ', ' + areaOf(c.premises)}</dt><dd>${places(c.premises).map(esc).join('<br>')}</dd></div>${f('Оплата', c.pay_day ? `до ${c.pay_day} числа` : '')}${f('Гарантийный взнос', money(c.deposit))}${f('НДС', c.vat_included ? 'включён в сумму' : 'не включён')}</dl>
        <table style="margin-top:12px"><thead><tr><th>Плата действует</th><th class="n">В месяц</th></tr></thead><tbody>${c.steps.map((s, i) => `<tr><td>с ${dt(s.date_from)}${c.steps[i + 1] ? '' : ` до ${dt(c.date_end)}`}</td><td class="n">${money(s.amount)}</td></tr>`).join('')}</tbody></table>${c.note ? `<p style="margin-top:10px;white-space:pre-line">${esc(c.note)}</p>` : ''}</div>`).join('') : '<p class="empty">Договоров нет.</p>'}</section>
      <section class="panel"><header><h2>Реквизиты и контакты</h2></header><dl class="facts">${f('БИН/ИИН', t.bin)}${f('Вид деятельности', t.activity)}${f('Руководитель', t.director)}${f('Контактное лицо', t.contact)}${f('Телефон', t.phone)}${f('Почта', t.email)}${f('Юридический адрес', t.legal_address)}${f('Банк', t.bank)}${f('ИИК', t.iik)}${f('БИК', t.bik)}${f('Кбе', t.kbe)}</dl>${t.note ? `<p style="margin-top:14px;white-space:pre-line">${esc(t.note)}</p>` : ''}</section>
    </div><section class="panel"><header><h2>Оплата за ${y} год</h2></header>
      <table><thead><tr><th>Месяц</th><th class="n">Начислено</th><th class="n">Оплачено</th></tr></thead><tbody>${sums.map((s, m) => `<tr><td>${MONTHS[m]}</td><td class="n">${s ? money(s) : '–'}</td><td class="n">нет данных</td></tr>`).join('')}<tr><th>За год</th><th class="n">${money(sums.reduce((a, b) => a + b, 0))}</th><th></th></tr></tbody></table>
      <p class="hint" style="margin-top:12px">Начислено по условиям договоров, по ставке на начало месяца. Неполные месяцы показаны полной суммой. Оплаты появятся после подключения выгрузки из 1С.</p></section></div>`;
  if (edit) {
    $('#edit').onclick = () => modal('Карточка арендатора', tenantFields(t), 'Сохранить', async v => { await api('PUT', `/tenants/${id}`, v); return 'Карточка сохранена'; });
    $('#addc').onclick = () => contractModal('Новый договор', null, seats, v => api('POST', `/tenants/${id}/contracts`, v));
    $$('[data-edit]').forEach(b => b.onclick = () => contractModal('Изменить договор', cs.find(c => c.id === +b.dataset.edit), [], v => api('PUT', `/contracts/${b.dataset.edit}`, v)));
    $$('[data-end]').forEach(b => b.onclick = () => modal('Расторгнуть договор', `<p>Помещения освободятся. Арендатор останется в списке действующих.</p><div class="grid" style="margin-top:14px">${inp('date', 'Дата расторжения', D.today, 'type="date" required')}</div>`, 'Расторгнуть', async v => { await api('POST', `/contracts/${b.dataset.end}/terminate`, v); return 'Договор расторгнут'; }));
    $('#seats').onclick = () => modal('Где размещён арендатор', `<p>Отметьте помещения, на которые договор ещё не внесён.</p><div style="margin-top:14px">${pickField(new Set(seats), id)}</div>`, 'Сохранить размещение', async () => { await api('PUT', `/tenants/${id}/placement`, { premises: $$('[data-premise]:checked', dlg).map(x => +x.dataset.premise) }); return 'Размещение сохранено'; }, wirePick);
    $('#arch').onclick = () => modal('Расторгнуть и перенести в архив', `<p>Все договоры арендатора будут расторгнуты, помещения освободятся. Карточка и история сохранятся в архиве.</p><div class="grid" style="margin-top:14px">${inp('date', 'Дата расторжения', D.today, 'type="date" required')}${inp('reason', 'Причина', '', '', 'wide')}</div>`, 'Перенести в архив', async v => { await api('POST', `/tenants/${id}/archive`, v); return 'Арендатор в архиве'; });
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
function contractFields(c, seats = [], tenantId = 0) {
  const chosen = new Set(c?.premises ?? seats);
  return `<div class="grid">${inp('number', 'Номер договора', c?.number, 'required')}${inp('date_signed', 'Дата подписания', c?.date_signed, 'type="date"')}${inp('date_start', 'Начало аренды', c?.date_start, 'type="date" required')}${inp('date_end', 'Окончание аренды', c?.date_end, 'type="date" required')}${inp('pay_day', 'Оплата до какого числа месяца', c?.pay_day, 'type="number" min="1" max="31"')}${inp('deposit', 'Гарантийный взнос, ₸', c?.deposit, 'type="number" min="0" step="0.01"')}</div>
  <fieldset><legend>Помещения</legend>${pickField(chosen, tenantId, c?.id)}</fieldset>
  <fieldset><legend>Арендная плата</legend><div data-steps>${(c?.steps ?? [{}]).map((s, i) => stepRow(s, !i)).join('')}</div><button type="button" class="btn" data-addstep>Добавить изменение платы</button>
  <label class="check" style="margin-top:10px"><input type="checkbox" name="vat_included" ${!c || c.vat_included ? 'checked' : ''}>Сумма включает НДС</label></fieldset>
  <fieldset><div class="grid">${area('contract_note', 'Примечание к договору', c?.note)}</div></fieldset>`;
}
function pickField(chosen, tenantId, contractId) {
  const groups = Object.groupBy(D.premises, p => `${floorName(p.floor)}, ${BLOCK[p.block].replace('Блок', 'блок')}`);
  return `<div class="pick">${Object.entries(groups).map(([g, ps]) => `<h3>${g}${ps.length > 1 ? ` <button type="button" class="link hint" data-all="${ps.map(p => p.id)}">выбрать все</button>` : ''}${ps[0].block === 'A' && wholeFloor(ps[0].floor).some(p => p.block === 'B') ? ` <button type="button" class="link hint" data-all="${wholeFloor(ps[0].floor).map(p => p.id)}">весь этаж, блоки A и B</button>` : ''}</h3><div class="opts">${ps.map(p => { const u = use(p), other = u.t && (u.c ? u.c.id !== contractId : u.t.id !== tenantId); return `<label class="check" title="${esc(other ? u.t.name + (u.c ? ', до ' + dt(u.c.date_end) : ', договор не внесён') : p.name)}"><input type="checkbox" data-premise="${p.id}" ${other ? 'data-busy' : ''} ${chosen.has(p.id) ? 'checked' : ''}><span>${esc(p.code)}${other ? ' <span class="hint">занято</span>' : ''}</span></label>`; }).join('')}</div>`).join('')}</div><p class="hint" data-sum aria-live="polite" style="margin-top:8px"></p><p class="hint">Можно отметить любые помещения на разных этажах. Если сдаётся часть площади, сначала разделите её в разделе «Помещения».</p>`;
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
const readContract = (root, v) => ({ number: v.number, date_signed: v.date_signed, date_start: v.date_start, date_end: v.date_end, pay_day: v.pay_day, deposit: v.deposit, vat_included: !!v.vat_included, note: v.contract_note,
  premises: $$('[data-premise]:checked', root).map(x => +x.dataset.premise), steps: $$('.step', root).map(s => ({ date_from: $('[data-from]', s)?.value, amount: $('[data-amount]', s).value })) });
function modal(title, body, action, fn, after) {
  dlg.innerHTML = `<form><h2>${title}</h2>${body}<p class="err" role="alert"></p><div class="acts"><button class="btn main">${action}</button><button type="button" class="btn" data-x>Отмена</button></div></form>`;
  $('[data-x]', dlg).onclick = () => dlg.close(); after?.(dlg);
  onSubmit($('form', dlg), async v => { const msg = await fn(v); dlg.close(); await refresh(msg); });
  dlg.showModal();
}
const contractModal = (title, c, seats, save) => modal(title, contractFields(c, seats, c?.tenant_id ?? +location.hash.split('/')[2]), 'Сохранить договор', async v => { await save(readContract(dlg, v)); return 'Договор сохранён'; }, wireSteps);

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
