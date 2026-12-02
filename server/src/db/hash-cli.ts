// Makes the SQL that creates the first admin, WITHOUT sending the password anywhere.
// You type the password here (hidden); only its argon2id hash goes into the SQL, which you paste into the Supabase SQL editor.
//   npm run admin:sql
import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { loadConfig } from '../config.js'
import { createPasswordHasher, passwordOk, PASSWORD_MESSAGE } from '../lib/password.js'

const config = loadConfig({
  NODE_ENV: 'development', DATABASE_URL: 'postgres://unused', JWT_ACCESS_SECRET: 'x'.repeat(40), UNSUBSCRIBE_SECRET: 'y'.repeat(40),
  ...(process.env.ARGON2_MEMORY_KIB ? { ARGON2_MEMORY_KIB: process.env.ARGON2_MEMORY_KIB } : {}),
})
const q = (s: string) => `'${s.replace(/'/g, "''")}'`

let muted = false
const sink = new Writable({ write(chunk, _enc, cb) { if (!muted) process.stderr.write(chunk); cb() } })
const rl = createInterface({ input: process.stdin, output: sink, terminal: process.stdin.isTTY })
// Lines are queued so piped input (non-interactive) and typed input both work.
const queue: string[] = []
const waiting: ((l: string) => void)[] = []
rl.on('line', (l) => { const w = waiting.shift(); if (w) w(l); else queue.push(l) })
const ask = (prompt: string, hidden = false) => new Promise<string>((resolve) => {
  process.stderr.write(prompt)
  muted = hidden
  const done = (l: string) => { muted = false; if (hidden) process.stderr.write('\n'); resolve(l) }
  const l = queue.shift()
  if (l !== undefined) done(l); else waiting.push(done)
})

const email = (await ask('Admin email: ')).trim().toLowerCase()
const name = (await ask('Admin name [Admin]: ')).trim() || 'Admin'
const password = await ask('Password (hidden): ', true)
const again = await ask('Repeat password (hidden): ', true)
rl.close()
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('That is not a valid email address.'); process.exit(1) }
if (password !== again) { console.error('The two passwords are different.'); process.exit(1) }
if (!passwordOk(password)) { console.error(PASSWORD_MESSAGE); process.exit(1) }

const hash = await createPasswordHasher(config).hash(password)
console.log(`-- First admin. Run supabase/06_manual_seed.sql FIRST (it creates the roles). Contains a password HASH, not the password.
insert into users (name, email, password_hash, role_id, status, password_changed_at)
select ${q(name)}, ${q(email)}, ${q(hash)}, r.id, 'active', now() from roles r where r.key = 'admin'
on conflict (email) do nothing;

-- Check (expect one row: active / admin):
-- select u.email, u.status, r.key as role from users u join roles r on r.id = u.role_id;`)
