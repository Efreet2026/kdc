// Локальный сайт KEN DALA. Запуск: node server.js [--port=7700] [--host=127.0.0.1] [--data=папка]
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDb, tx, backup } from './db.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const PORT = Number(arg('port', 7700));
const HOST = arg('host', '127.0.0.1');
const DATA = path.resolve(ROOT, arg('data', 'data'));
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
const cookie = (v, age) => `kd_session=${v}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}`;
function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  run('INSERT INTO sessions VALUES(?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
  res.setHeader('Set-Cookie', cookie(token, SESSION_MS / 1000));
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
function contractInput(b, id = 0, tenantId = 0) {
  b ??= {};
  const c = {
    number: need(b.number, 'Номер договора'), date_signed: date(b.date_signed, 'Дата подписания', true),
    date_start: date(b.date_start, 'Начало аренды'), date_end: date(b.date_end, 'Окончание аренды'),
    pay_day: num(b.pay_day, 'День оплаты', { optional: true, int: true, min: 1, max: 31 }),
    vat_included: b.vat_included ? 1 : 0, deposit: num(b.deposit, 'Гарантийный взнос', { optional: true }),
    note: str(b.note, 4000),
  };
  if (c.date_end < c.date_start) bad('Окончание аренды раньше начала.');
  if (!Array.isArray(b.premises) || !b.premises.length) bad('Выберите хотя бы одно помещение.');
  c.premises = [...new Set(b.premises.map(Number))];
  for (const p of c.premises) {
    const pr = one('SELECT code FROM premises WHERE id=? AND retired=0', p) ?? bad('Помещение не найдено. Обновите страницу.');
    const clash = one(`SELECT t.name, c.number, c.date_start, c.date_end FROM contract_premises cp
      JOIN contracts c ON c.id=cp.contract_id JOIN tenants t ON t.id=c.tenant_id
      WHERE cp.premise_id=? AND c.id<>? AND c.terminated_at IS NULL AND c.date_start<=? AND c.date_end>=?`, p, id, c.date_end, c.date_start);
    if (clash) throw new Fail(409, `Помещение ${pr.code} на эти даты уже занято: ${clash.name}, договор ${clash.number}.`);
    const sits = placedBy(p, tenantId);
    if (sits) throw new Fail(409, `В помещении ${pr.code} размещён арендатор ${sits.name} (договор не внесён). Сначала измените его размещение.`);
  }
  if (!Array.isArray(b.steps) || !b.steps.length) bad('Укажите арендную плату.');
  c.steps = b.steps.map((s, i) => ({ date_from: i ? date(s?.date_from, 'Плата действует с') : c.date_start, amount: num(s?.amount, 'Плата в месяц') }));
  c.steps.forEach((s, i) => {
    if (i && s.date_from <= c.steps[i - 1].date_from) bad('Периоды оплаты должны идти по порядку дат.');
    if (s.date_from > c.date_end) bad('Период оплаты начинается после окончания договора.');
  });
  return c;
}
function saveContract(c, tenantId, id) {
  const v = [c.number, c.date_signed, c.date_start, c.date_end, c.pay_day, c.vat_included, c.deposit, c.note];
  if (id) {
    run('UPDATE contracts SET number=?,date_signed=?,date_start=?,date_end=?,pay_day=?,vat_included=?,deposit=?,note=? WHERE id=?', ...v, id);
    run('DELETE FROM contract_premises WHERE contract_id=?', id);
    run('DELETE FROM rent_steps WHERE contract_id=?', id);
  } else {
    id = Number(run(`INSERT INTO contracts(number,date_signed,date_start,date_end,pay_day,vat_included,deposit,note,tenant_id,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`, ...v, tenantId, now()).lastInsertRowid);
  }
  for (const p of c.premises) {
    run('INSERT INTO contract_premises VALUES(?,?)', id, p);
    run('DELETE FROM placements WHERE tenant_id=? AND premise_id=?', tenantId, p); // теперь размещение подтверждено договором
  }
  for (const s of c.steps) run('INSERT INTO rent_steps VALUES(?,?,?)', id, s.date_from, s.amount);
  return id;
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
const liveContracts = id => q('SELECT c.id, c.number FROM contract_premises cp JOIN contracts c ON c.id=cp.contract_id WHERE cp.premise_id=? AND c.terminated_at IS NULL', id);
const unlink = (c, p) => run('DELETE FROM contract_premises WHERE contract_id=? AND premise_id=?', c, p);
const link = (c, p) => run('INSERT INTO contract_premises VALUES(?,?)', c, p);

// Делит помещение на части. Нерасторгнутые договоры переходят на все части, расторгнутые остаются на исходном.
function splitPremise(id, b) {
  const p = premiseOr404(id);
  if (!Array.isArray(b.parts) || b.parts.length < 2 || b.parts.length > 20) bad('Укажите от 2 до 20 частей.');
  const parts = b.parts.map(x => ({ code: need(x?.code, 'Номер части'), area: num(x?.area, 'Площадь части', { optional: true, max: 1e5 }) }));
  if (new Set(parts.map(x => x.code)).size !== parts.length) bad('Номера частей должны различаться.');
  if (p.area != null && parts.reduce((s, x) => s + (x.area ?? 0), 0) > p.area + 0.01) bad(`Сумма площадей частей больше площади помещения (${p.area} м²).`);
  const live = liveContracts(id), seats = q('SELECT tenant_id FROM placements WHERE premise_id=?', id);
  for (const x of parts) {
    const old = one('SELECT id,parent_id,retired FROM premises WHERE code=?', x.code);
    if (old && !(old.retired && old.parent_id === id)) throw new Fail(409, `Помещение с номером ${x.code} уже есть.`);
    let pid = old?.id;
    if (old) run('UPDATE premises SET retired=0,area=? WHERE id=?', x.area, pid);
    else pid = Number(run('INSERT INTO premises(code,name,floor,block,category,area,parent_id) VALUES(?,?,?,?,?,?,?)', x.code, `${p.name}, часть`, p.floor, p.block, p.category, x.area, id).lastInsertRowid);
    for (const c of live) link(c.id, pid);
    run('DELETE FROM placements WHERE premise_id=?', pid);
    for (const s of seats) run('INSERT INTO placements VALUES(?,?)', s.tenant_id, pid);
  }
  for (const c of live) unlink(c.id, id);
  run('DELETE FROM placements WHERE premise_id=?', id);
  run('UPDATE premises SET retired=1 WHERE id=?', id);
  return p;
}
function mergePremise(partId) {
  const parent = one('SELECT * FROM premises WHERE id=?', premiseOr404(partId).parent_id ?? bad('Это помещение не делили.'));
  const parts = q('SELECT id,code FROM premises WHERE parent_id=? AND retired=0', parent.id).map(p => ({ ...p, live: liveContracts(p.id) }));
  // часть могла быть разделена дальше: тогда среди скрытых есть та, у которой остались действующие части
  if (one('SELECT 1 FROM premises c JOIN premises p ON p.id=c.parent_id WHERE p.parent_id=? AND p.retired=1 AND c.retired=0', parent.id)) throw new Fail(409, 'Одна из частей разделена ещё раз. Сначала объедините её.');
  const live = new Map(parts.flatMap(p => p.live.map(c => [c.id, c.number])));
  for (const [cid, number] of live) if (!parts.every(p => p.live.some(c => c.id === cid))) throw new Fail(409, `Объединить нельзя: по договору ${number} сдана только часть площади.`);
  const seats = parts.map(p => q('SELECT tenant_id FROM placements pl JOIN tenants t ON t.id=pl.tenant_id WHERE premise_id=? AND t.archived_at IS NULL', p.id).map(s => s.tenant_id).join());
  if (new Set(seats).size > 1) throw new Fail(409, 'Объединить нельзя: части заняты по-разному.');
  if (seats[0] && live.size) throw new Fail(409, 'Объединить нельзя: на часть площади есть договор другого арендатора.');
  for (const p of parts) run('DELETE FROM placements WHERE premise_id=?', p.id);
  if (seats[0]) run('INSERT INTO placements VALUES(?,?)', Number(seats[0]), parent.id);
  for (const [cid] of live) { for (const p of parts) unlink(cid, p.id); link(cid, parent.id); }
  run('UPDATE premises SET retired=1 WHERE parent_id=?', parent.id);
  run('UPDATE premises SET retired=0 WHERE id=?', parent.id);
  return parent;
}
const mustBeActive = t => { if (t.archived_at) throw new Fail(409, 'Арендатор в архиве. Сначала верните его в работу.'); };
function endDate(v) {
  const d = date(v, 'Дата расторжения');
  return d > today() ? bad('Дата расторжения не может быть в будущем.') : d;
}
const otherAdmins = id => one("SELECT count(*) n FROM users WHERE role='admin' AND active=1 AND id<>?", id).n;

function allData() {
  const contracts = q('SELECT * FROM contracts ORDER BY date_start DESC, id DESC');
  const by = new Map(contracts.map(c => [c.id, Object.assign(c, { premises: [], steps: [] })]));
  for (const r of q('SELECT * FROM contract_premises')) by.get(r.contract_id).premises.push(r.premise_id);
  for (const r of q('SELECT * FROM rent_steps ORDER BY date_from')) by.get(r.contract_id).steps.push({ date_from: r.date_from, amount: r.amount });
  return { today: today(), placements: q('SELECT * FROM placements'), zones: q('SELECT * FROM zone_contacts'), premises: q('SELECT * FROM premises ORDER BY floor,block,id'), tenants: q('SELECT * FROM tenants ORDER BY name'), contracts };
}

// ---------- маршруты: [метод, путь, роль, обработчик] ----------
const routes = [
  ['GET', /^\/api\/session$/, null, ({ user }) => ({ user: user ?? null, setup: !one('SELECT 1 FROM users') })],
  ['POST', /^\/api\/setup$/, null, async ({ b, req, res }) => {
    if (!/^(::1|127\.|::ffff:127\.)/.test(req.socket.remoteAddress)) throw new Fail(403, 'Первую учётную запись создают на компьютере, где запущен сайт.');
    const l = login(b.login), n = need(b.name, 'Имя'), h = await hashPass(password(b.password));
    if (one('SELECT 1 FROM users')) throw new Fail(409, 'Администратор уже создан.');
    const id = run("INSERT INTO users(login,name,role,pass,created_at) VALUES(?,?,'admin',?,?)", l, n, h, now()).lastInsertRowid;
    log({ name: n }, 'Создана учётная запись администратора'); startSession(res, id);
  }],
  ['POST', /^\/api\/login$/, null, async ({ b, req, res }) => {
    const l = str(b.login, 40).toLowerCase(), p = str(b.password, 200) && b.password;
    const key = req.socket.remoteAddress + '|' + l;
    throttle(key); missed(key);
    const u = one('SELECT * FROM users WHERE login=? AND active=1', l);
    if (!await checkPass(p || '', u?.pass ?? DUMMY) || !u) throw new Fail(401, 'Неверный логин или пароль.');
    attempts.delete(key); startSession(res, u.id);
  }],
  ['POST', /^\/api\/logout$/, 'viewer', ({ req, res }) => {
    run('DELETE FROM sessions WHERE token_hash=?', sha(tokenOf(req))); res.setHeader('Set-Cookie', cookie('', 0));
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
    run('DELETE FROM placements WHERE tenant_id=?', id);
    for (const p of new Set(b.premises.map(Number))) {
      const pr = premiseOr404(p), sits = placedBy(p, id);
      if (sits) throw new Fail(409, `Помещение ${pr.code} занимает ${sits.name}.`);
      const c = one('SELECT c.tenant_id, c.number, t.name FROM contract_premises cp JOIN contracts c ON c.id=cp.contract_id JOIN tenants t ON t.id=c.tenant_id WHERE cp.premise_id=? AND c.terminated_at IS NULL AND c.date_end>=?', p, today());
      if (c) throw new Fail(409, `На помещение ${pr.code} уже есть договор ${c.number}: ${c.name}.`);
      run('INSERT INTO placements VALUES(?,?)', id, p);
    }
    log(user, `Изменено размещение: ${t.name}`);
  })],
  ['POST', /^\/api\/tenants\/(\d+)\/contracts$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const t = tenantOr404(id); mustBeActive(t); const c = contractInput(b, 0, id); saveContract(c, id);
    log(user, `Добавлен договор ${c.number}: ${t.name}`);
  })],
  ['PUT', /^\/api\/contracts\/(\d+)$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const old = one('SELECT * FROM contracts WHERE id=?', id); if (!old) throw new Fail(404, 'Договор не найден.');
    if (old.terminated_at) throw new Fail(409, 'Договор расторгнут, изменить его нельзя.');
    const c = contractInput(b, id, old.tenant_id); saveContract(c, old.tenant_id, id);
    log(user, `Изменён договор ${c.number}: ${tenantOr404(old.tenant_id).name}`);
  })],
  ['POST', /^\/api\/contracts\/(\d+)\/terminate$/, 'editor', ({ b, id, user }) => tx(db, () => {
    const c = one('SELECT * FROM contracts WHERE id=? AND terminated_at IS NULL', id); if (!c) throw new Fail(404, 'Действующий договор не найден.');
    run('UPDATE contracts SET terminated_at=? WHERE id=?', endDate(b.date), id);
    log(user, `Расторгнут договор ${c.number}: ${tenantOr404(c.tenant_id).name}`);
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

async function readBody(req) {
  if (!/^application\/json/.test(req.headers['content-type'] ?? '')) bad('Ожидаются данные JSON.');
  const parts = []; let size = 0;
  for await (const c of req) { if ((size += c.length) > 1e6) throw new Fail(413, 'Слишком большой запрос.'); parts.push(c); }
  let b; try { b = JSON.parse(Buffer.concat(parts).toString() || '{}'); } catch { bad('Неверный формат данных.'); }
  return b && typeof b === 'object' && !Array.isArray(b) ? b : bad('Неверный формат данных.');
}
// Принимаем запросы только по адресу самого компьютера, чтобы чужой сайт не мог обратиться к нашему.
function hostAllowed(req) {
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
    if (req.method !== 'GET' && req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) throw new Fail(403, 'Запрос с другого сайта отклонён.');
    const user = userOf(req);
    if (r[2] && !user) throw new Fail(401, 'Войдите в систему.');
    if (r[2] && RANK[user.role] < RANK[r[2]]) throw new Fail(403, 'Недостаточно прав для этого действия.');
    const b = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : {};
    send(200, await r[3]({ req, res, b, user, id: Number(r[1].exec(url)[1]) }) ?? { ok: true });
  } catch (e) {
    if (!(e instanceof Fail)) console.error(e);
    if (!res.headersSent) send(e.status ?? 500, { error: e instanceof Fail ? e.message : 'Внутренняя ошибка. Подробности в окне сервера.' });
  }
}).listen(PORT, HOST, () => console.log(`KEN DALA: http://localhost:${PORT}\nЧтобы остановить сайт, закройте это окно.`))
  .on('error', e => { console.error(e.code === 'EADDRINUSE' ? `Порт ${PORT} занят: сайт, вероятно, уже запущен.` : e); process.exit(1); });

const doBackup = () => { try { backup(db, DATA, today()); } catch (e) { console.error('Резервная копия не создана:', e.message); } };
doBackup(); setInterval(doBackup, 3600e3).unref();
