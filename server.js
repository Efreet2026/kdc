// Локальный сайт KEN DALA. Запуск: node server.js [--port=7700] [--host=127.0.0.1] [--data=папка] [--public=https://имя:порт] [--backups=папка]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDb, tx, backup } from './db.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const PORT = Number(arg('port', 7700));
const HOST = arg('host', '127.0.0.1');
// Адрес, по которому сайт открывают через HTTPS-посредника (Caddy) на этом же компьютере.
const PUBLIC = arg('public') ? new URL(arg('public')) : null;
if (PUBLIC && PUBLIC.protocol !== 'https:') { console.error('Адрес в --public должен начинаться с https://'); process.exit(1); }
const DATA = path.resolve(ROOT, arg('data', 'data'));
const BACKUPS = path.resolve(ROOT, arg('backups', path.join(DATA, 'backups')));
const SESSION_MS = 12 * 3600e3;
const CATEGORIES = ['main', 'mini', 'maxi', 'infinite', 'hub', 'conference', 'fitness', 'restaurant', 'own', 'other'];

const db = openDb(DATA);
const q = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
const run = (sql, ...p) => db.prepare(sql).run(...p);

class Fail extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => { throw new Fail(400, msg); };
const now = () => new Date().toISOString();
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const log = (user, action) => run('INSERT INTO audit(at,user_name,action) VALUES(?,?,?)', now(), user.name, action);

// ---------- пароли и сеансы ----------
const scrypt = promisify(crypto.scrypt);
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
async function hashPass(p) {
  const salt = crypto.randomBytes(16);
  return salt.toString('hex') + ':' + (await scrypt(p, salt, 64)).toString('hex');
}
async function checkPass(p, stored) {
  const [salt, hash] = stored.split(':').map(x => Buffer.from(x, 'hex'));
  return crypto.timingSafeEqual(await scrypt(p, salt, 64), hash);
}
const DUMMY = await hashPass(crypto.randomUUID());
const attempts = new Map(); // защита от перебора: 8 ошибок → пауза 5 минут
function throttle(key) {
  const a = attempts.get(key);
  if (a && a.until < Date.now()) attempts.delete(key);
  else if (a && a.n >= 8) throw new Fail(429, 'Слишком много попыток входа. Подождите 5 минут.');
}
function missed(key) {
  const a = attempts.get(key) ?? { n: 0 };
  attempts.set(key, { n: a.n + 1, until: Date.now() + 5 * 60e3 });
}
const LOCAL = /^(::1$|127\.|::ffff:127\.)/;
// Запрос пришёл через HTTPS-посредника. Тогда адрес посетителя – последний в X-Forwarded-For: его дописывает сам посредник.
const viaProxy = req => !!PUBLIC && LOCAL.test(req.socket.remoteAddress) && (req.headers.host ?? '').toLowerCase() === PUBLIC.host;
const clientIp = req => viaProxy(req) ? (req.headers['x-forwarded-for'] ?? '').split(',').at(-1).trim() || 'неизвестен' : req.socket.remoteAddress;
const cookie = (req, v, age) => `kd_session=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${viaProxy(req) ? '; Secure' : ''}`;
function startSession(req, res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  run('INSERT INTO sessions VALUES(?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', cookie(req, token, SESSION_MS / 1000));
}
const tokenOf = req => /(?:^|;\s*)kd_session=([0-9a-f]{64})/.exec(req.headers.cookie ?? '')?.[1];
function userOf(req) {
  const t = tokenOf(req);
  return t && one(`SELECT u.id,u.login,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id
    WHERE s.token_hash=? AND s.expires>? AND u.active=1`, sha(t), Date.now());
}

// ---------- проверка данных ----------
const str = (v, max = 500) => {
  if (v == null) return '';
  if (typeof v !== 'string') bad('Неверный формат данных.');
  if (v.length > max) bad(`Слишком длинный текст (больше ${max} знаков).`);
  return v.trim();
};
const need = (v, label) => str(v) || bad(`Заполните поле «${label}».`);
function date(v, label, optional) {
  if (!v && optional) return null;
  const d = typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) ? new Date(v + 'T00:00:00Z') : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== v) bad(`Укажите дату в поле «${label}».`);
  return v;
}
function num(v, label, { optional, int, min = 0, max = 1e12 } = {}) {
  if (v === '' || v == null) return optional ? null : bad(`Заполните поле «${label}».`);
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) bad(`Проверьте число в поле «${label}».`);
  return Math.round(n * 100) / 100;
}
function password(v) {
  if (typeof v !== 'string' || v.length < 10) bad('Пароль должен быть не короче 10 знаков.');
  if (v.length > 200) bad('Пароль слишком длинный.');
  return v;
}
const login = v => { const s = need(v, 'Логин').toLowerCase(); return /^[a-z0-9._-]{3,40}$/.test(s) ? s : bad('Логин: от 3 знаков, латинские буквы, цифры, точка, дефис.'); };

const T_FIELDS = ['name', 'bin', 'activity', 'director', 'contact', 'phone', 'email', 'legal_address', 'bank', 'iik', 'bik', 'kbe', 'note'];
function tenantInput(b, id = 0) {
  const t = Object.fromEntries(T_FIELDS.map(f => [f, str(b?.[f], f === 'note' ? 4000 : 500)]));
  need(t.name, 'Название арендатора');
  t.bin = t.bin.replace(/\s/g, ''); t.iik = t.iik.replace(/\s/g, '').toUpperCase(); t.bik = t.bik.toUpperCase();
  if (t.bin && !/^\d{12}$/.test(t.bin)) bad('БИН/ИИН должен состоять из 12 цифр.');
  if (t.iik && !/^KZ[0-9A-Z]{18}$/.test(t.iik)) bad('ИИК: 20 знаков, начинается с KZ.');
  if (t.email && !/^[^\s@]+@[^\s@]+$/.test(t.email)) bad('Проверьте адрес почты.');
  const twin = t.bin && one('SELECT name,archived_at FROM tenants WHERE bin=? AND id<>?', t.bin, id);
  if (twin) throw new Fail(409, `Арендатор с таким БИН/ИИН уже есть: ${twin.name}${twin.archived_at ? ' (в архиве, его можно вернуть)' : ''}.`);
  return t;
}
const placedBy = (premiseId, exceptTenant) => one('SELECT t.name FROM placements pl JOIN tenants t ON t.id=pl.tenant_id WHERE pl.premise_id=? AND t.archived_at IS NULL AND t.id<>?', premiseId, exceptTenant);
const dayBefore = v => new Date(Date.parse(v) - 864e5).toISOString().slice(0, 10);
const endOf = c => c.amendments.findLast(a => a.date_end)?.date_end ?? c.date_end;
// Периоды договора с постоянным перечнем площадей: [{ from, to, premises }]
const segments = c => [{ date_from: c.date_start, premises: c.premises }, ...c.amendments].map((x, i, all) => ({ from: x.date_from, to: all[i + 1] ? dayBefore(all[i + 1].date_from) : endOf(c), premises: x.premises }));
function fullContracts() {
  const list = q('SELECT * FROM contracts ORDER BY date_start DESC, id DESC').map(c => Object.assign(c, { premises: [], steps: [], amendments: [] })), by = new Map(list.map(c => [c.id, c]));
  for (const r of q('SELECT * FROM contract_premises')) by.get(r.contract_id).premises.push(r.premise_id);
  for (const r of q('SELECT * FROM rent_steps ORDER BY date_from')) by.get(r.contract_id).steps.push({ date_from: r.date_from, amount: r.amount });
  const am = new Map();
  for (const a of q('SELECT * FROM amendments ORDER BY date_from')) { am.set(a.id, a); by.get(a.contract_id).amendments.push(Object.assign(a, { premises: [] })); }
  for (const r of q('SELECT * FROM amendment_premises')) am.get(r.amendment_id).premises.push(r.premise_id);
  return list;
}
const contractOr404 = id => fullContracts().find(c => c.id === id) ?? (() => { throw new Fail(404, 'Договор не найден.'); })();
const mustBeOpen = c => { if (c.terminated_at) throw new Fail(409, 'Договор расторгнут, изменить его нельзя.'); };
const premiseList = v => {
  if (!Array.isArray(v) || !v.length) bad('Выберите хотя бы одно помещение.');
  return [...new Set(v.map(Number))];
};
// Проверяет договор вместе со всеми доп. соглашениями: порядок дат и пересечения с другими арендаторами.
function checkContract(c, id, tenantId) {
  const end = endOf(c);
  c.amendments.forEach((a, i) => {
    if (a.date_from <= (c.amendments[i - 1]?.date_from ?? c.date_start)) bad(`Доп. соглашение ${a.number} должно действовать позже начала договора, и даты соглашений не должны совпадать.`);
    if (a.date_from > end) bad(`Доп. соглашение ${a.number} начинается после окончания договора.`);
  });
  const others = fullContracts().filter(o => o.id !== id && !o.terminated_at).map(o => ({ o, segs: segments(o) }));
  for (const seg of segments(c)) for (const p of seg.premises) {
    const pr = one('SELECT code FROM premises WHERE id=? AND retired=0', p) ?? bad('Помещение не найдено. Обновите страницу.');
    const hit = others.find(({ segs }) => segs.some(x => x.premises.includes(p) && x.from <= seg.to && x.to >= seg.from));
    if (hit) throw new Fail(409, `Помещение ${pr.code} на эти даты уже занято: ${tenantOr404(hit.o.tenant_id).name}, договор ${hit.o.number}.`);
    const sits = seg.to >= today() && placedBy(p, tenantId);
    if (sits) throw new Fail(409, `В помещении ${pr.code} размещён арендатор ${sits.name} (договор не внесён). Сначала измените его размещение.`);
  }
}
// Действующий договор заменяет отметку «размещён без договора». Старые договоры из истории её не трогают.
function dropPlacements(contractId) {
  const c = contractOr404(contractId);
  if (endOf(c) >= today()) for (const p of new Set(segments(c).flatMap(x => x.premises))) run('DELETE FROM placements WHERE tenant_id=? AND premise_id=?', c.tenant_id, p);
}
function mainInput(v, id, tenantId) {
  if (!v) return null;
  const m = one('SELECT id,tenant_id,main_id FROM contracts WHERE id=?', Number(v));
  if (!m || m.tenant_id !== tenantId || m.id === id) bad('Основной договор не найден.');
  if (m.main_id) bad('Выбранный договор сам дополнительный. Выберите основной.');
  if (id && one('SELECT 1 FROM contracts WHERE main_id=?', id)) bad('У этого договора есть дополнительные, он должен оставаться основным.');
  return m.id;
}
function amendmentInput(b) {
  return {
    number: need(b.number, 'Номер соглашения'), date_signed: date(b.date_signed, 'Дата подписания', true), date_from: date(b.date_from, 'Действует с'),
    date_end: date(b.date_end, 'Новое окончание аренды', true), amount: num(b.amount, 'Новая плата в месяц', { optional: true }), note: str(b.note, 4000), premises: premiseList(b.premises),
  };
}
const byDate = (a, b) => a.date_from.localeCompare(b.date_from);
function contractInput(b, id = 0, tenantId = 0) {
  b ??= {};
  const c = {
    number: need(b.number, 'Номер договора'), date_signed: date(b.date_signed, 'Дата подписания', true),
    date_start: date(b.date_start, 'Начало аренды'), date_end: date(b.date_end, 'Окончание аренды'),
    pay_day: num(b.pay_day, 'День оплаты', { optional: true, int: true, min: 1, max: 31 }),
    vat_included: b.vat_included ? 1 : 0, deposit: num(b.deposit, 'Гарантийный взнос', { optional: true }),
    note: str(b.note, 4000), main_id: mainInput(b.main_id, id, tenantId), amendments: id ? contractOr404(id).amendments : [],
  };
  if (c.date_end < c.date_start) bad('Окончание аренды раньше начала.');
  c.premises = premiseList(b.premises);
  if (!Array.isArray(b.steps) || !b.steps.length) bad('Укажите арендную плату.');
  c.steps = b.steps.map((s, i) => ({ date_from: i ? date(s?.date_from, 'Плата действует с') : c.date_start, amount: num(s?.amount, 'Плата в месяц') }));
  c.steps.forEach((s, i) => {
    if (i && s.date_from <= c.steps[i - 1].date_from) bad('Периоды оплаты должны идти по порядку дат.');
    if (s.date_from > c.date_end) bad('Период оплаты начинается после окончания договора.');
  });
  checkContract(c, id, tenantId);
  return c;
}
function saveContract(c, tenantId, id) {
  const v = [c.number, c.date_signed, c.date_start, c.date_end, c.pay_day, c.vat_included, c.deposit, c.note, c.main_id];
  if (id) {
    run('UPDATE contracts SET number=?,date_signed=?,date_start=?,date_end=?,pay_day=?,vat_included=?,deposit=?,note=?,main_id=? WHERE id=?', ...v, id);
    run('DELETE FROM contract_premises WHERE contract_id=?', id);
    run('DELETE FROM rent_steps WHERE contract_id=?', id);
  } else {
    id = Number(run(`INSERT INTO contracts(number,date_signed,date_start,date_end,pay_day,vat_included,deposit,note,main_id,tenant_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`, ...v, tenantId, now()).lastInsertRowid);
  }
  for (const p of c.premises) run('INSERT INTO contract_premises VALUES(?,?)', id, p);
  for (const s of c.steps) run('INSERT INTO rent_steps VALUES(?,?,?)', id, s.date_from, s.amount);
  dropPlacements(id);
  return id;
}
const contractOfAmendment = id => contractOr404((one('SELECT contract_id FROM amendments WHERE id=?', id) ?? (() => { throw new Fail(404, 'Доп. соглашение не найдено.'); })()).contract_id);
function saveAmendment(c, a, id = 0) {
  c.amendments = [...c.amendments.filter(x => x.id !== id), a].sort(byDate);
  checkContract(c, c.id, c.tenant_id);
  const v = [a.number, a.date_signed, a.date_from, a.date_end, a.amount, a.note];
  if (id) { run('UPDATE amendments SET number=?,date_signed=?,date_from=?,date_end=?,amount=?,note=? WHERE id=?', ...v, id); run('DELETE FROM amendment_premises WHERE amendment_id=?', id); }
  else id = Number(run('INSERT INTO amendments(number,date_signed,date_from,date_end,amount,note,contract_id) VALUES(?,?,?,?,?,?,?)', ...v, c.id).lastInsertRowid);
  for (const p of a.premises) run('INSERT INTO amendment_premises VALUES(?,?)', id, p);
  dropPlacements(c.id);
}
function premiseInput(b, id = 0) {
  const p = {
    code: need(b.code, 'Номер'), name: need(b.name, 'Название'),
    floor: num(b.floor, 'Этаж', { int: true, min: 0, max: 9 }),
    block: ['A', 'B', 'AB', 'C'].includes(b.block) ? b.block : bad('Выберите блок.'),
    category: CATEGORIES.includes(b.category) ? b.category : bad('Выберите тип помещения.'),
    area: num(b.area, 'Площадь', { optional: true, max: 1e5 }), seats: num(b.seats, 'Рабочих мест', { optional: true, int: true, max: 5000 }),
    note: str(b.note, 2000),
  };
  if (p.block === 'C' && p.floor > 4) bad('В блоке C только 4 этажа.');
  if (one('SELECT 1 FROM premises WHERE code=? AND id<>?', p.code, id)) throw new Fail(409, `Помещение с номером ${p.code} уже есть.`);
  return p;
}
const tenantOr404 = id => one('SELECT * FROM tenants WHERE id=?', id) ?? (() => { throw new Fail(404, 'Арендатор не найден.'); })();
const premiseOr404 = id => one('SELECT * FROM premises WHERE id=? AND retired=0', id) ?? (() => { throw new Fail(404, 'Помещение не найдено. Обновите страницу.'); })();
// Все перечни площадей нерасторгнутых договоров (исходные и по соглашениям), где есть это помещение.
const liveSets = p => [
  ...q("SELECT 'contract' kind, c.id, c.number FROM contract_premises x JOIN contracts c ON c.id=x.contract_id WHERE x.premise_id=? AND c.terminated_at IS NULL", p),
  ...q("SELECT 'amendment' kind, a.id, c.number FROM amendment_premises x JOIN amendments a ON a.id=x.amendment_id JOIN contracts c ON c.id=a.contract_id WHERE x.premise_id=? AND c.terminated_at IS NULL", p)];
const unlink = (set, p) => run(`DELETE FROM ${set.kind}_premises WHERE ${set.kind}_id=? AND premise_id=?`, set.id, p);
const link = (set, p) => run(`INSERT INTO ${set.kind}_premises VALUES(?,?)`, set.id, p);

// Делит помещение на части. Нерасторгнутые договоры переходят на все части, расторгнутые остаются на исходном.
function splitPremise(id, b) {
  const p = premiseOr404(id);
  if (!Array.isArray(b.parts) || b.parts.length < 2 || b.parts.length > 20) bad('Укажите от 2 до 20 частей.');
  const parts = b.parts.map(x => ({ code: need(x?.code, 'Номер части'), area: num(x?.area, 'Площадь части', { optional: true, max: 1e5 }) }));
  if (new Set(parts.map(x => x.code)).size !== parts.length) bad('Номера частей должны различаться.');
  if (p.area != null && parts.reduce((s, x) => s + (x.area ?? 0), 0) > p.area + 0.01) bad(`Сумма площадей частей больше площади помещения (${p.area} м²).`);
  const live = liveSets(id), seats = q('SELECT tenant_id FROM placements WHERE premise_id=?', id);
  for (const x of parts) {
    const old = one('SELECT id,parent_id,retired FROM premises WHERE code=?', x.code);
    if (old && !(old.retired && old.parent_id === id)) throw new Fail(409, `Помещение с номером ${x.code} уже есть.`);
    let pid = old?.id;
    if (old) run('UPDATE premises SET retired=0,area=? WHERE id=?', x.area, pid);
    else pid = Number(run('INSERT INTO premises(code,name,floor,block,category,area,parent_id) VALUES(?,?,?,?,?,?,?)', x.code, `${p.name}, часть`, p.floor, p.block, p.category, x.area, id).lastInsertRowid);
    for (const c of live) link(c, pid);
    run('DELETE FROM placements WHERE premise_id=?', pid);
    for (const s of seats) run('INSERT INTO placements VALUES(?,?)', s.tenant_id, pid);
  }
  for (const c of live) unlink(c, id);
  run('DELETE FROM placements WHERE premise_id=?', id);
  run('UPDATE premises SET retired=1 WHERE id=?', id);
  return p;
}
function mergePremise(partId) {
  const parent = one('SELECT * FROM premises WHERE id=?', premiseOr404(partId).parent_id ?? bad('Это помещение не делили.'));
  const parts = q('SELECT id,code FROM premises WHERE parent_id=? AND retired=0', parent.id).map(p => ({ ...p, live: liveSets(p.id) }));
  // часть могла быть разделена дальше: тогда среди скрытых есть та, у которой остались действующие части
  if (one('SELECT 1 FROM premises c JOIN premises p ON p.id=c.parent_id WHERE p.parent_id=? AND p.retired=1 AND c.retired=0', parent.id)) throw new Fail(409, 'Одна из частей разделена ещё раз. Сначала объедините её.');
  const live = new Map(parts.flatMap(p => p.live.map(c => [c.kind + c.id, c])));
  for (const c of live.values()) if (!parts.every(p => p.live.some(x => x.kind === c.kind && x.id === c.id))) throw new Fail(409, `Объединить нельзя: по договору ${c.number} сдана только часть площади.`);
  const seats = parts.map(p => q('SELECT tenant_id FROM placements pl JOIN tenants t ON t.id=pl.tenant_id WHERE premise_id=? AND t.archived_at IS NULL', p.id).map(s => s.tenant_id).join());
  if (new Set(seats).size > 1) throw new Fail(409, 'Объединить нельзя: части заняты по-разному.');
  if (seats[0] && live.size) throw new Fail(409, 'Объединить нельзя: на часть площади есть договор другого арендатора.');
  for (const p of parts) run('DELETE FROM placements WHERE premise_id=?', p.id);
  if (seats[0]) run('INSERT INTO placements VALUES(?,?)', Number(seats[0]), parent.id);
  for (const c of live.values()) { for (const p of parts) unlink(c, p.id); link(c, parent.id); }
  run('UPDATE premises SET retired=1 WHERE parent_id=?', parent.id);
  run('UPDATE premises SET retired=0 WHERE id=?', parent.id);
  return parent;
}
// ---------- парковка ----------
const SPOT_KINDS = ['tenant', 'guest', 'admin', 'disabled', 'charge', 'free', 'unset'];
const spotOr404 = id => one('SELECT * FROM parking_spots WHERE id=?', id) ?? (() => { throw new Fail(404, 'Парковочное место не найдено. Обновите страницу.'); })();
const spotHolder = s => [s.kind, s.tenant_id ?? '', s.holder].join('|');
function assignSpots(b) {
  if (!Array.isArray(b.ids) || !b.ids.length) bad('Укажите хотя бы одно место.');
  const kind = SPOT_KINDS.includes(b.kind) ? b.kind : bad('Выберите, чьё это место.');
  const s = { kind, tenant_id: null, holder: '', note: str(b.note, 500) };
  if (kind === 'tenant') {
    if (b.tenant_id) { const t = tenantOr404(Number(b.tenant_id)); mustBeActive(t); s.tenant_id = t.id; }
    else s.holder = str(b.holder) || bad('Выберите арендатора или впишите название компании.');
  }
  const spots = [...new Set(b.ids.map(Number))].map(spotOr404), opened = spots.find(x => x.id === Number(b.opened));
  for (const x of spots) { // нельзя случайно забрать чужое, гостевое или служебное место, вписав лишний номер
    if (['free', 'unset'].includes(x.kind) || [spotHolder(s), opened && spotHolder(opened)].includes(spotHolder(x))) continue;
    throw new Fail(409, `Место ${x.code} занято: ${x.tenant_id ? tenantOr404(x.tenant_id).name : x.holder || { guest: 'гостевое', admin: 'администрация БЦ', disabled: 'для инвалидов', charge: 'зарядка для авто' }[x.kind]}. Сначала освободите его.`);
  }
  for (const x of spots) run('UPDATE parking_spots SET kind=?,tenant_id=?,holder=?,note=? WHERE id=?', s.kind, s.tenant_id, s.holder, s.note, x.id);
  return spots.map(x => x.code).join(', ');
}
const planInfo = () => { const p = one('SELECT id,uploaded_at,legend,date_box,gates FROM parking_plans ORDER BY id DESC LIMIT 1'); return p ? { ...p, legend: JSON.parse(p.legend), date_box: JSON.parse(p.date_box), gates: JSON.parse(p.gates) } : null; };
const box = b => Object.fromEntries(['x', 'y', 'w', 'h'].map(k => [k, typeof b[k] === 'number' && b[k] >= 0 && b[k] <= 1 ? b[k] : bad('Рамка вышла за границы плана.')]));
function spotInput(b, id = 0) {
  const s = { code: need(b.code, 'Номер места').slice(0, 12), ...box(b), route: [1, 2].includes(Number(b.route ?? 2)) ? Number(b.route ?? 2) : bad('Выберите правило въезда.') };
  if (s.w < 0.002 || s.h < 0.002) bad('Место слишком маленькое.');
  if (one('SELECT 1 FROM parking_spots WHERE code=? AND id<>?', s.code, id)) throw new Fail(409, `Место ${s.code} уже есть на плане.`);
  return s;
}
// Браузер показывает план картинкой, поэтому первую страницу PDF превращаем в PNG средствами Windows.
async function savePlan(data) {
  const is = (...bytes) => bytes.every((x, i) => data[i] === x);
  const ext = is(0x89, 0x50, 0x4e, 0x47) ? 'png' : is(0xff, 0xd8, 0xff) ? 'jpg' : is(0x25, 0x50, 0x44, 0x46) ? 'pdf' : bad('Подойдёт файл PDF, PNG или JPG.');
  const dir = path.join(DATA, 'plans'), name = `parking-${now().replace(/\D/g, '')}`, file = path.join(dir, `${name}.${ext}`);
  fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(file, data);
  if (ext !== 'pdf') return { file: path.basename(file), type: ext === 'png' ? 'image/png' : 'image/jpeg' };
  if (process.platform !== 'win32') bad('PDF можно загрузить только на Windows. Сохраните план как PNG.');
  try { await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'pdf2png.ps1'), '-In', file, '-Out', path.join(dir, name + '.png')], { timeout: 60e3, windowsHide: true }); }
  catch (e) { console.error('PDF не преобразован:', e.message); bad('Не удалось прочитать PDF. Сохраните план как PNG и загрузите картинку.'); }
  return { file: name + '.png', type: 'image/png' };
}
const mustBeActive = t => { if (t.archived_at) throw new Fail(409, 'Арендатор в архиве. Сначала верните его в работу.'); };
function endDate(v) {
  const d = date(v, 'Дата расторжения');
  return d > today() ? bad('Дата расторжения не может быть в будущем.') : d;
}
const otherAdmins = id => one("SELECT count(*) n FROM users WHERE role='admin' AND active=1 AND id<>?", id).n;

function allData() {
  return { today: today(), placements: q('SELECT * FROM placements'), zones: q('SELECT * FROM zone_contacts'), premises: q('SELECT * FROM premises ORDER BY floor,block,id'), tenants: q('SELECT * FROM tenants ORDER BY name'), contracts: fullContracts(),
    parking: q('SELECT * FROM parking_spots ORDER BY id'), plan: planInfo() };
}

// ---------- маршруты: [метод, путь, роль, обработчик, предел файла] ----------
const routes = [
  ['GET', /^\/api\/session$/, null, ({ user }) => ({ user: user ?? null, setup: !one('SELECT 1 FROM users') })],
  ['POST', /^\/api\/setup$/, null, async ({ b, req, res }) => {
    if (!LOCAL.test(clientIp(req))) throw new Fail(403, 'Первую учётную запись создают на компьютере, где запущен сайт.');
    const l = login(b.login), n = need(b.name, 'Имя'), h = await hashPass(password(b.password));
    if (one('SELECT 1 FROM users')) throw new Fail(409, 'Администратор уже создан.');
    const id = run("INSERT INTO users(login,name,role,pass,created_at) VALUES(?,?,'admin',?,?)", l, n, h, now()).lastInsertRowid;
    log({ name: n }, 'Создана учётная запись администратора'); startSession(req, res, id);
  }],
  ['POST', /^\/api\/login$/, null, async ({ b, req, res }) => {
    const l = str(b.login, 40).toLowerCase(), p = str(b.password, 200) && b.password;
    const key = clientIp(req) + '|' + l;
    throttle(key); missed(key);
    const u = one('SELECT * FROM users WHERE login=? AND active=1', l);
    if (!await checkPass(p || '', u?.pass ?? DUMMY) || !u) throw new Fail(401, 'Неверный логин или пароль.');
    attempts.delete(key); startSession(req, res, u.id);
  }],
  ['POST', /^\/api\/logout$/, 'viewer', ({ req, res }) => {
    run('DELETE FROM sessions WHERE token_hash=?', sha(tokenOf(req))); res.setHeader('Set-Cookie', cookie(req, '', 0));
  }],
  ['GET', /^\/api\/data$/, 'viewer', allData],

  ['POST', /^\/api\/tenants$/, 'editor', ({ b, user }) => tx(db, () => {
    const t = tenantInput(b.tenant), c = b.contract ? contractInput(b.contract) : null;
    const id = Number(run(`INSERT INTO tenants(${T_FIELDS},created_at,updated_at) VALUES(${T_FIELDS.map(() => '?')},?,?)`, ...T_FIELDS.map(f => t[f]), now(), now()).lastInsertRowid);
    if (c) saveContract(c, id);
    log(user, `Добавлен арендатор: ${t.name}`); return { id };
  })],
  ['PUT', /^\/api\/tenants\/(\d+)$/, 'editor', ({ b, id, user }) => tx(db, () => {
    tenantOr404(id); const t = tenantInput(b, id);
    run(`UPDATE tenants SET ${T_FIELDS.map(f => f + '=?')},updated_at=? WHERE id=?`, ...T_FIELDS.map(f => t[f]), now(), id);
    log(user, `Изменена карточка: ${t.name}`);
  })],
  ['POST', /^\/api\/tenants\/(\d+)\/archive$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const t = tenantOr404(id); mustBeActive(t); const d = endDate(b.date);
    run('UPDATE contracts SET terminated_at=? WHERE tenant_id=? AND terminated_at IS NULL', d, id);
    run('UPDATE tenants SET archived_at=?,archive_reason=?,updated_at=? WHERE id=?', d, str(b.reason, 1000), now(), id);
    run("UPDATE parking_spots SET kind='free',tenant_id=NULL,note='' WHERE tenant_id=?", id);
    log(user, `Перенесён в архив: ${t.name}`);
  })],
  ['POST', /^\/api\/tenants\/(\d+)\/restore$/, 'editor', ({ id, user }) => tx(db, () => {
    const t = tenantOr404(id);
    run('DELETE FROM placements WHERE tenant_id=?', id); // прежние места могли занять другие
    run('UPDATE tenants SET archived_at=NULL,archive_reason=NULL,updated_at=? WHERE id=?', now(), id);
    log(user, `Возвращён из архива: ${t.name}`);
  })],
  ['PUT', /^\/api\/tenants\/(\d+)\/placement$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const t = tenantOr404(id); mustBeActive(t);
    if (!Array.isArray(b.premises)) bad('Неверный формат данных.');
    const contracts = fullContracts().filter(c => !c.terminated_at);
    run('DELETE FROM placements WHERE tenant_id=?', id);
    for (const p of new Set(b.premises.map(Number))) {
      const pr = premiseOr404(p), sits = placedBy(p, id);
      if (sits) throw new Fail(409, `Помещение ${pr.code} занимает ${sits.name}.`);
      const c = contracts.find(c => segments(c).some(x => x.to >= today() && x.premises.includes(p)));
      if (c) throw new Fail(409, `На помещение ${pr.code} уже есть договор ${c.number}: ${tenantOr404(c.tenant_id).name}.`);
      run('INSERT INTO placements VALUES(?,?)', id, p);
    }
    log(user, `Изменено размещение: ${t.name}`);
  })],
  ['POST', /^\/api\/tenants\/(\d+)\/contracts$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const t = tenantOr404(id); mustBeActive(t); const c = contractInput(b, 0, id); saveContract(c, id);
    log(user, `Добавлен договор ${c.number}: ${t.name}`);
  })],
  ['PUT', /^\/api\/contracts\/(\d+)$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const old = contractOr404(id); mustBeOpen(old);
    const c = contractInput(b, id, old.tenant_id); saveContract(c, old.tenant_id, id);
    log(user, `Изменён договор ${c.number}: ${tenantOr404(old.tenant_id).name}`);
  })],
  ['POST', /^\/api\/contracts\/(\d+)\/terminate$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const c = one('SELECT * FROM contracts WHERE id=? AND terminated_at IS NULL', id); if (!c) throw new Fail(404, 'Действующий договор не найден.');
    const d = endDate(b.date);
    run('UPDATE contracts SET terminated_at=? WHERE id=?', d, id);
    if (b.with_additional) run('UPDATE contracts SET terminated_at=? WHERE main_id=? AND terminated_at IS NULL', d, id);
    log(user, `Расторгнут договор ${c.number}: ${tenantOr404(c.tenant_id).name}`);
  })],
  ['POST', /^\/api\/contracts\/(\d+)\/amendments$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const c = contractOr404(id); mustBeOpen(c); saveAmendment(c, amendmentInput(b)); log(user, `Добавлено доп. соглашение ${str(b.number)} к договору ${c.number}`);
  })],
  ['PUT', /^\/api\/amendments\/(\d+)$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const c = contractOfAmendment(id); mustBeOpen(c); saveAmendment(c, amendmentInput(b), id); log(user, `Изменено доп. соглашение ${str(b.number)} к договору ${c.number}`);
  })],
  ['DELETE', /^\/api\/amendments\/(\d+)$/, 'editor', ({ id, user }) => tx(db, () => {
    const c = contractOfAmendment(id); mustBeOpen(c); const a = c.amendments.find(x => x.id === id);
    c.amendments = c.amendments.filter(x => x.id !== id); checkContract(c, c.id, c.tenant_id);
    run('DELETE FROM amendments WHERE id=?', id); log(user, `Удалено доп. соглашение ${a.number} к договору ${c.number}`);
  })],
  ['POST', /^\/api\/premises$/, 'editor', ({ b, user }) => tx(db, () => {
    const p = premiseInput(b), k = Object.keys(p);
    run(`INSERT INTO premises(${k}) VALUES(${k.map(() => '?')})`, ...Object.values(p)); log(user, `Добавлено помещение ${p.code}`);
  })],
  ['PUT', /^\/api\/premises\/(\d+)$/, 'editor', ({ b, id, user }) => tx(db, () => {
    premiseOr404(id);
    const p = premiseInput(b, id);
    run(`UPDATE premises SET ${Object.keys(p).map(f => f + '=?')} WHERE id=?`, ...Object.values(p), id); log(user, `Изменено помещение ${p.code}`);
  })],
  ['POST', /^\/api\/premises\/(\d+)\/split$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const p = splitPremise(id, b); log(user, `Помещение ${p.code} разделено на части: ${b.parts.length}`);
  })],
  ['POST', /^\/api\/premises\/(\d+)\/merge$/, 'editor', ({ id, user }) => tx(db, () => {
    log(user, `Части снова объединены в помещение ${mergePremise(id).code}`);
  })],

  ['GET', /^\/api\/parking\/plan$/, 'viewer', () => {
    const p = one('SELECT file,type FROM parking_plans ORDER BY id DESC LIMIT 1') ?? (() => { throw new Fail(404, 'План не загружен.'); })();
    return new Raw(fs.readFileSync(path.join(DATA, 'plans', p.file)), p.type);
  }],
  ['POST', /^\/api\/parking\/plan$/, 'editor', async ({ b, user }) => {
    const old = planInfo(), p = await savePlan(b), keep = v => v ? JSON.stringify(v) : null; run('INSERT INTO parking_plans(file,type,uploaded_at,legend,date_box,gates) VALUES(?,?,?,?,?,?)', p.file, p.type, now(), keep(old?.legend), keep(old?.date_box), keep(old?.gates)); log(user, 'Загружен план парковки');
  }, 40e6],
  ...['legend', 'date_box'].map(field => ['PUT', new RegExp(`^/api/parking/${field}$`), 'editor', ({ b }) => {
    const p = planInfo() ?? bad('Сначала загрузите план.'); run(`UPDATE parking_plans SET ${field}=? WHERE id=?`, b.off ? null : JSON.stringify(box(b)), p.id);
  }]),
  ['PUT', /^\/api\/parking\/gates$/, 'editor', ({ b }) => {
    const p = planInfo(), g = p?.gates && Object.hasOwn(p.gates, String(b.gate)) ? p.gates[b.gate] : bad('Такого КПП на плане нет.');
    Object.assign(g, box({ ...g, x: b.x, y: b.y })); run('UPDATE parking_plans SET gates=? WHERE id=?', JSON.stringify(p.gates), p.id);
  }],
  ['PUT', /^\/api\/parking\/assign$/, 'editor', ({ b, user }) => tx(db, () => { log(user, `Изменены парковочные места: ${assignSpots(b)}`); })],
  ['POST', /^\/api\/parking\/spots$/, 'editor', ({ b, user }) => tx(db, () => {
    const s = spotInput(b), id = Number(run('INSERT INTO parking_spots(code,x,y,w,h,route) VALUES(?,?,?,?,?,?)', s.code, s.x, s.y, s.w, s.h, s.route).lastInsertRowid);
    log(user, `Добавлено парковочное место ${s.code}`); return { id };
  })],
  ['PUT', /^\/api\/parking\/spots\/(\d+)$/, 'editor', ({ b, id }) => tx(db, () => {
    spotOr404(id); const s = spotInput(b, id); run('UPDATE parking_spots SET code=?,x=?,y=?,w=?,h=?,route=? WHERE id=?', s.code, s.x, s.y, s.w, s.h, s.route, id);
  })],
  ['DELETE', /^\/api\/parking\/spots\/(\d+)$/, 'editor', ({ id, user }) => tx(db, () => {
    const s = spotOr404(id); if (s.kind === 'tenant') throw new Fail(409, `Место ${s.code} занято. Сначала освободите его.`);
    run('DELETE FROM parking_spots WHERE id=?', id); log(user, `Удалено парковочное место ${s.code}`);
  })],

  ['PUT', /^\/api\/zones$/, 'editor', ({ b, user }) => tx(db, () => {
    if (!CATEGORIES.includes(b.category)) bad('Неизвестный тип помещений.');
    run('INSERT INTO zone_contacts VALUES(?,?) ON CONFLICT(category) DO UPDATE SET text=excluded.text', b.category, str(b.text, 1000));
    log(user, 'Изменены контакты ресепшна');
  })],
  ['GET', /^\/api\/users$/, 'admin', () => ({ users: q('SELECT id,login,name,role,active FROM users ORDER BY name'), audit: q('SELECT at,user_name,action FROM audit ORDER BY id DESC LIMIT 50') })],
  ['POST', /^\/api\/users$/, 'admin', async ({ b, user }) => {
    const l = login(b.login), n = need(b.name, 'Имя'), r = role(b.role), h = await hashPass(password(b.password));
    if (one('SELECT 1 FROM users WHERE login=?', l)) throw new Fail(409, 'Такой логин уже есть.');
    run('INSERT INTO users(login,name,role,pass,created_at) VALUES(?,?,?,?,?)', l, n, r, h, now()); log(user, `Создана учётная запись ${l}`);
  }],
  ['PUT', /^\/api\/users\/(\d+)$/, 'admin', async ({ b, id, user, req }) => {
    const l = login(b.login), n = need(b.name, 'Имя'), r = role(b.role), active = b.active ? 1 : 0;
    const h = b.password ? await hashPass(password(b.password)) : null;
    tx(db, () => {
      if (!one('SELECT 1 FROM users WHERE id=?', id)) throw new Fail(404, 'Учётная запись не найдена.');
      if ((r !== 'admin' || !active) && !otherAdmins(id)) throw new Fail(409, 'Это единственный администратор, его нельзя отключить или понизить.');
      if (one('SELECT 1 FROM users WHERE login=? AND id<>?', l, id)) throw new Fail(409, 'Такой логин уже есть.');
      run('UPDATE users SET login=?,name=?,role=?,active=?,pass=coalesce(?,pass) WHERE id=?', l, n, r, active, h, id);
      if (h || !active) run('DELETE FROM sessions WHERE user_id=? AND token_hash<>?', id, sha(tokenOf(req)));
      log(user, `Изменена учётная запись ${l}`);
    });
  }],
  ['DELETE', /^\/api\/users\/(\d+)$/, 'admin', ({ id, user }) => tx(db, () => {
    if (id === user.id) throw new Fail(409, 'Нельзя удалить собственную учётную запись.');
    const u = one('SELECT login FROM users WHERE id=?', id); if (!u) throw new Fail(404, 'Учётная запись не найдена.');
    run('DELETE FROM users WHERE id=?', id); log(user, `Удалена учётная запись ${u.login}`);
  })],
];
const RANK = { viewer: 1, editor: 2, admin: 3 };
const role = r => Object.hasOwn(RANK, r) ? r : bad('Выберите права.');

class Raw { constructor(data, type) { this.data = data; this.type = type; } } // ответ файлом, а не JSON
async function readBytes(req, max) {
  const parts = []; let size = 0;
  for await (const c of req) { if ((size += c.length) > max) throw new Fail(413, 'Слишком большой файл.'); parts.push(c); }
  return Buffer.concat(parts);
}
async function readBody(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) bad('Ожидаются данные JSON.');
  const data = await readBytes(req, 1e6);
  let b; try { b = JSON.parse(data.toString() || '{}'); } catch { bad('Неверный формат данных.'); }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : bad('Неверный формат данных.');
}
// Принимаем запросы только по адресу самого компьютера, чтобы чужой сайт не мог обратиться к нашему.
function hostAllowed(req) {
  if (viaProxy(req)) return true;
  const h = (req.headers.host ?? '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || net.isIP(h) > 0 || h === os.hostname().toLowerCase();
}
const FILES = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/styles.css': ['styles.css', 'text/css'], '/logo.svg': ['logo.svg', 'image/svg+xml'] };

http.createServer(async (req, res) => {
  const send = (status, body, type = 'application/json') => {
    res.writeHead(status, {
      'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  try {
    if (!hostAllowed(req)) throw new Fail(403, 'Адрес не разрешён.');
    const url = req.url.split('?')[0];
    if (req.method === 'GET' && Object.hasOwn(FILES, url)) return send(200, fs.readFileSync(path.join(ROOT, 'public', FILES[url][0])), FILES[url][1]);
    const r = routes.find(([m, re]) => m === req.method && re.test(url));
    if (!r) throw new Fail(404, 'Не найдено.');
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== (viaProxy(req) ? PUBLIC.origin : `http://${req.headers.host}`)) throw new Fail(403, 'Запрос с другого сайта отклонён.');
    const user = userOf(req);
    if (r[2] && !user) throw new Fail(401, 'Войдите в систему.');
    if (r[2] && RANK[user.role] < RANK[r[2]]) throw new Fail(403, 'Недостаточно прав для этого действия.');
    const b = r[4] ? await readBytes(req, r[4]) : ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {}; // r[4] – предел размера загружаемого файла
    const out = await r[3]({ req, res, b, user, id: Number(r[1].exec(url)[1]) }) ?? { ok: true };
    out instanceof Raw ? send(200, out.data, out.type) : send(200, out);
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    if (!res.headersSent) send(e.status ?? 500, { error: e instanceof Fail ? e.message : 'Внутренняя ошибка. Подробности в окне сервера.' });
  }
}).listen(PORT, HOST, () => console.log(`KEN DALA: http://localhost:${PORT}${PUBLIC ? ' и ' + PUBLIC.origin : ''}\nЧтобы остановить сайт, закройте это окно.`))
  .on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Порт ${PORT} занят: сайт, вероятно, уже запущен.` : e); process.exit(1); });

const doBackup = () => { try { backup(db, DATA, BACKUPS, today()); } catch (e) { console.error('Резервная копия не создана:', e.message); } };
doBackup(); setInterval(doBackup, 3600e3).unref();
