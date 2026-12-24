// База данных: структура таблиц, стартовый перечень помещений, резервные копии.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, login TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('admin','editor','viewer')),
  active INTEGER NOT NULL DEFAULT 1, pass TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS premises(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  floor INTEGER NOT NULL, block TEXT NOT NULL CHECK(block IN ('A','B','AB','C')),
  category TEXT NOT NULL, area REAL, seats INTEGER, note TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS tenants(
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, bin TEXT NOT NULL DEFAULT '',
  activity TEXT NOT NULL DEFAULT '', director TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '', phone TEXT NOT NULL DEFAULT '', email TEXT NOT NULL DEFAULT '',
  legal_address TEXT NOT NULL DEFAULT '', bank TEXT NOT NULL DEFAULT '', iik TEXT NOT NULL DEFAULT '',
  bik TEXT NOT NULL DEFAULT '', kbe TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  archived_at TEXT, archive_reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contracts(
  id INTEGER PRIMARY KEY, tenant_id INTEGER NOT NULL REFERENCES tenants(id),
  number TEXT NOT NULL, date_signed TEXT, date_start TEXT NOT NULL, date_end TEXT NOT NULL,
  pay_day INTEGER, vat_included INTEGER NOT NULL DEFAULT 1, deposit REAL,
  note TEXT NOT NULL DEFAULT '', terminated_at TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS contract_premises(
  contract_id INTEGER NOT NULL REFERENCES contracts(id), premise_id INTEGER NOT NULL REFERENCES premises(id),
  PRIMARY KEY(contract_id, premise_id));
CREATE TABLE IF NOT EXISTS rent_steps(
  contract_id INTEGER NOT NULL REFERENCES contracts(id), date_from TEXT NOT NULL, amount REAL NOT NULL,
  PRIMARY KEY(contract_id, date_from));
-- Размещение без внесённого договора: известно только, кто где сидит.
CREATE TABLE IF NOT EXISTS placements(
  tenant_id INTEGER NOT NULL REFERENCES tenants(id), premise_id INTEGER NOT NULL REFERENCES premises(id),
  PRIMARY KEY(tenant_id, premise_id));
CREATE TABLE IF NOT EXISTS zone_contacts(category TEXT PRIMARY KEY, text TEXT NOT NULL);
-- Доп. соглашения: с date_from у договора новый полный перечень площадей и, если указаны, новые плата и срок.
CREATE TABLE IF NOT EXISTS amendments(
  id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id), number TEXT NOT NULL,
  date_signed TEXT, date_from TEXT NOT NULL, date_end TEXT, amount REAL, note TEXT NOT NULL DEFAULT '',
  UNIQUE(contract_id, date_from));
CREATE TABLE IF NOT EXISTS amendment_premises(
  amendment_id INTEGER NOT NULL REFERENCES amendments(id) ON DELETE CASCADE, premise_id INTEGER NOT NULL REFERENCES premises(id),
  PRIMARY KEY(amendment_id, premise_id));
-- Парковка. x, y, w, h – доли ширины и высоты плана. holder – компания, которой нет в списке арендаторов.
CREATE TABLE IF NOT EXISTS parking_spots(
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, kind TEXT NOT NULL DEFAULT 'unset',
  tenant_id INTEGER REFERENCES tenants(id), holder TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
  x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL);
-- Действует последний загруженный план, файлы прежних остаются в data/plans.
CREATE TABLE IF NOT EXISTS parking_plans(
  id INTEGER PRIMARY KEY, file TEXT NOT NULL, type TEXT NOT NULL, uploaded_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit(
  id INTEGER PRIMARY KEY, at TEXT NOT NULL, user_name TEXT NOT NULL, action TEXT NOT NULL);
`;

// Номера HUB (101-110) и Infinite Space (A1-A21, B1-B25), макси-офисов (201C-203C, 301C-303C) и мини-офисов (1-28) настоящие, остальные временные до планов этажей.
function seedPremises(db) {
  const ins = db.prepare('INSERT INTO premises(code,name,floor,block,category) VALUES(?,?,?,?,?)');
  for (let i = 101; i <= 110; i++) ins.run(String(i), `Кабинет ${i}`, 1, 'A', 'hub');
  ins.run('CONF', 'Конференц-зал', 1, 'A', 'conference');
  ins.run('1B', 'Основная площадь', 1, 'B', 'main');
  ins.run('1C', 'Основная площадь', 1, 'C', 'main');
  ins.run('FIT', 'Фитнес-центр Shenergy', 2, 'A', 'fitness');
  for (let i = 1; i <= 28; i++) if (i !== 13 && i !== 27) ins.run(`Мини-${i}`, `Мини-офис ${i}`, 2, 'B', 'mini'); // 13 и 27 в нумерации нет
  for (const [f, codes] of [[2, ['201C', '202C', '203C']], [3, ['301C', '302C', '303C']]]) for (const c of codes) ins.run(c, `Макси-офис ${c}`, f, 'C', 'maxi');
  for (const [b, n] of [['A', 21], ['B', 25]]) for (let i = 1; i <= n; i++) ins.run(b + i, `Кабинет ${b}${i}`, 4, b, 'infinite');
  ins.run('AZURE', 'Ресторан Azure', 4, 'C', 'restaurant');
  for (const f of [3, 5, 6, 7, 8, 9]) for (const b of ['A', 'B']) ins.run(`${f}${b}`, 'Основная площадь', f, b, 'main');
}

export function openDb(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, 'kendala.db'));
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=3000;');
  db.exec(SCHEMA);
  // Дополнительный договор ссылается на основной.
  if (!db.prepare('PRAGMA table_info(contracts)').all().some(c => c.name === 'main_id'))
    db.exec('ALTER TABLE contracts ADD COLUMN main_id INTEGER REFERENCES contracts(id)');
  // Рамка на плане парковки, где сайт рисует живой список мест поверх напечатанного: JSON {x,y,w,h} или пусто.
  if (!db.prepare('PRAGMA table_info(parking_plans)').all().some(c => c.name === 'legend')) db.exec('ALTER TABLE parking_plans ADD COLUMN legend TEXT');
  // Такая же рамка для даты: сайт ставит в неё текущую поверх напечатанной.
  if (!db.prepare('PRAGMA table_info(parking_plans)').all().some(c => c.name === 'date_box')) db.exec('ALTER TABLE parking_plans ADD COLUMN date_box TEXT');
  // Правило проезда места: 1 – въезд через КПП №5, 2 – въезд через КПП №6 (выезды описаны в app.js, ROUTES).
  if (!db.prepare('PRAGMA table_info(parking_spots)').all().some(c => c.name === 'route')) db.exec('ALTER TABLE parking_spots ADD COLUMN route INTEGER NOT NULL DEFAULT 2');
  // Где на плане стоят КПП: JSON { номер: { x, y, w, h – отметка, lx, ly, lw – место подписи относительно отметки, up – подпись растёт вверх } }.
  if (!db.prepare('PRAGMA table_info(parking_plans)').all().some(c => c.name === 'gates')) db.exec('ALTER TABLE parking_plans ADD COLUMN gates TEXT');
  // Деление площадей: части ссылаются на исходное помещение, оно скрывается (retired), но остаётся в истории.
  if (!db.prepare('PRAGMA table_info(premises)').all().some(c => c.name === 'retired')) tx(db, () => {
    db.exec('ALTER TABLE premises ADD COLUMN parent_id INTEGER REFERENCES premises(id)');
    db.exec('ALTER TABLE premises ADD COLUMN retired INTEGER NOT NULL DEFAULT 0');
  });
  if (!db.prepare('SELECT count(*) n FROM premises').get().n) tx(db, () => seedPremises(db));
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Одна копия базы в день и все файлы планов парковки.
export function backup(db, dir, folder, day) {
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, `kendala-${day}.db`);
  if (!fs.existsSync(file)) db.prepare('VACUUM INTO ?').run(file);
  const plans = path.join(dir, 'plans');
  if (fs.existsSync(plans)) fs.cpSync(plans, path.join(folder, 'plans'), { recursive: true, force: false }); // прежние копии не перезаписываем
}
