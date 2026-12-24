// Выкладка изменений на сервер. Запуск: node deploy.mjs [--target=папка сайта] [--backups=папка копий] [--backup-only]
// Адреса по умолчанию берутся из server.local.json: { "target": "...", "backups": "..." }. Файл в git не попадает.
// 1) проверки, 2) резервная копия программы и базы в папку копий на сервере, 3) копирование только изменённых файлов программы.
// Папку data на сервере скрипт только читает и никогда не меняет.
import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process'; import { DatabaseSync } from 'node:sqlite';

const ROOT = import.meta.dirname, arg = (n, d) => process.argv.find(a => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const LOCAL = fs.existsSync(path.join(ROOT, 'server.local.json')) ? JSON.parse(fs.readFileSync(path.join(ROOT, 'server.local.json'), 'utf8')) : {};
const TARGET = arg('target', LOCAL.target), BACKUPS = arg('backups', LOCAL.backups) && path.resolve(ROOT, arg('backups', LOCAL.backups));
const FILES = ['db.js', 'server.js', 'package.json', 'pdf2png.ps1', 'public/index.html', 'public/app.js', 'public/styles.css', 'public/logo.svg'];
const stop = msg => { console.error('ОСТАНОВЛЕНО: ' + msg); process.exit(1); };
const hash = b => crypto.createHash('sha256').update(b).digest('hex');
const read = f => fs.existsSync(f) ? fs.readFileSync(f) : null;
const same = (a, b) => a && b ? hash(a) === hash(b) : a === b;

if (!TARGET || !BACKUPS) stop('укажите --target и --backups или создайте server.local.json.');
const DB = path.join(TARGET, 'data/kendala.db');
if (!fs.existsSync(path.join(TARGET, 'server.js')) || !fs.existsSync(DB)) stop(`в ${TARGET} не найден сайт KEN DALA. Проверьте, что диск подключён.`);

if (!fs.existsSync(BACKUPS)) stop(`папка копий ${BACKUPS} недоступна. Без резервной копии сервер не обновляю.`);

const changed = FILES.filter(f => !same(read(path.join(ROOT, f)), read(path.join(TARGET, f))));
const only = process.argv.includes('--backup-only');
if (!only) {
  if (!changed.length) { console.log('На сервере уже последняя версия, копировать нечего.'); process.exit(0); }
  const t = spawnSync(process.execPath, ['test/smoke.js'], { cwd: ROOT, encoding: 'utf8' });
  if (t.status !== 0) stop('проверки не прошли, на сервере ничего не изменено.\n' + t.stderr.slice(-1500));
  console.log(t.stdout.trim());
}

// Базу по сети не открываем: SQLite с журналом WAL так повредить можно. Читаем файлы дважды: если между чтениями ничего не изменилось, снимок целый.
const d = new Date(), p2 = n => String(n).padStart(2, '0');
const dir = path.join(BACKUPS, 'Перед обновлением', `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`);
fs.mkdirSync(path.join(dir, 'public'), { recursive: true });
let snap;
for (let i = 0; i < 10 && !snap; i++) {
  const a = [read(DB), read(DB + '-wal')], b = [read(DB), read(DB + '-wal')];
  if (same(a[0], b[0]) && same(a[1], b[1])) snap = a; else Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
}
if (!snap) stop('база сейчас непрерывно меняется, копию снять не удалось. На сервере ничего не изменено.');
const copy = path.join(dir, 'kendala.db');
fs.writeFileSync(copy, snap[0]); if (snap[1]) fs.writeFileSync(copy + '-wal', snap[1]);
const s = new DatabaseSync(copy); s.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE'); s.close(); // журнал вливается в базу, остаётся один файл
const c = new DatabaseSync(copy, { readOnly: true }), check = c.prepare('PRAGMA integrity_check').get().integrity_check;
if (check !== 'ok') stop('копия базы повреждена: ' + check + '. На сервере ничего не изменено.');
const n = t => c.prepare(`SELECT count(*) n FROM ${t}`).get().n;
for (const f of FILES) { const b = read(path.join(TARGET, f)); if (b) fs.writeFileSync(path.join(dir, f), b); }
fs.cpSync(path.join(TARGET, 'data/plans'), path.join(dir, 'plans'), { recursive: true });
console.log(`Резервная копия: ${dir}\nБаза цела: арендаторов ${n('tenants')}, договоров ${n('contracts')}, мест парковки ${n('parking_spots')}.`);
c.close();
if (only) process.exit(0);

for (const f of changed) {
  fs.copyFileSync(path.join(ROOT, f), path.join(TARGET, f));
  if (!same(read(path.join(ROOT, f)), read(path.join(TARGET, f)))) stop(`${f} скопирован с ошибкой. Прежняя версия лежит в резервной копии.`);
  console.log('Обновлён: ' + f);
}
console.log(changed.some(f => /^(server|db)\.js$/.test(f)) ? 'НУЖЕН ПЕРЕЗАПУСК на сервере: Restart-Service KenDala' : 'Перезапуск не нужен, достаточно обновить страницу.');
