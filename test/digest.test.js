import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb, migrate } from '../server/db.js';
import { digestWindow, runDigest } from '../server/lib/digest.js';
import { createMailer } from '../server/lib/mailer.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function insertLead(db, { name, email, message = 'Enquiry', team = 'sales', createdAt }) {
  db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
    name,
    email,
    message,
    team,
    new Date(createdAt).toISOString(),
  );
}

test('digestWindow returns exact IST boundaries for yesterday', () => {
  const now = new Date('2026-04-10T09:00:00.000+05:30');
  const { ymd, start, end } = digestWindow(now);

  assert.equal(ymd, '2026-04-09');
  assert.equal(start.toISOString(), '2026-04-08T18:30:00.000Z');
  assert.equal(end.toISOString(), '2026-04-09T18:29:59.999Z');
});

test('runDigest includes leads across the full IST day and excludes out-of-window leads', async () => {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 0 });
  const now = new Date('2026-04-10T09:00:00.000+05:30');

  // Out of window: 1 ms before start of 2026-04-09 IST
  insertLead(db, {
    name: 'Before Start',
    email: 'before@mail.example',
    createdAt: '2026-04-08T23:59:59.999+05:30',
  });
  // Exact start boundary: 12:00:00.000 AM IST
  insertLead(db, {
    name: 'Exact Start',
    email: 'start@mail.example',
    createdAt: '2026-04-09T00:00:00.000+05:30',
  });
  // Shortly after midnight IST (falls on previous UTC calendar day 2026-04-08)
  insertLead(db, {
    name: 'Early Morning IST',
    email: 'early@mail.example',
    createdAt: '2026-04-09T01:30:00.000+05:30',
  });
  // Shortly before end of IST day
  insertLead(db, {
    name: 'Late Night IST',
    email: 'late@mail.example',
    createdAt: '2026-04-09T23:45:00.000+05:30',
  });
  // Exact end boundary: 11:59:59.999 PM IST
  insertLead(db, {
    name: 'Exact End',
    email: 'end@mail.example',
    createdAt: '2026-04-09T23:59:59.999+05:30',
  });
  // Out of window: exact start of 2026-04-10 IST (today)
  insertLead(db, {
    name: 'After End',
    email: 'after@mail.example',
    createdAt: '2026-04-10T00:00:00.000+05:30',
  });

  const result = await runDigest(db, mailer, now);

  assert.equal(result.date, '2026-04-09');
  assert.equal(result.count, 4);
  assert.deepEqual(
    result.leads.map((l) => l.name),
    ['Exact Start', 'Early Morning IST', 'Late Night IST', 'Exact End'],
  );

  const outbox = db.prepare('SELECT to_addr, subject, body FROM outbox').all();
  assert.equal(outbox.length, 1);
  assert.equal(outbox[0].to_addr, 'sales-head@leaddesk.example');
  assert.equal(outbox[0].subject, 'Lead summary for 2026-04-09');
  assert.match(outbox[0].body, /^4 new leads on 2026-04-09:/);
  assert.match(outbox[0].body, /Exact Start/);
  assert.match(outbox[0].body, /Early Morning IST/);
  assert.match(outbox[0].body, /Late Night IST/);
  assert.match(outbox[0].body, /Exact End/);
  assert.doesNotMatch(outbox[0].body, /Before Start/);
  assert.doesNotMatch(outbox[0].body, /After End/);
});

test('digestWindow produces identical IST boundaries regardless of server TZ', () => {
  const timezones = ['UTC', 'Asia/Kolkata', 'America/New_York', 'Asia/Tokyo'];
  const script = `
    import { digestWindow } from './server/lib/digest.js';
    const w = digestWindow(new Date('2026-04-10T09:00:00.000+05:30'));
    console.log(JSON.stringify({ ymd: w.ymd, start: w.start.toISOString(), end: w.end.toISOString() }));
  `;

  for (const tz of timezones) {
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT,
      env: { ...process.env, TZ: tz },
      encoding: 'utf8',
    });
    assert.deepEqual(
      JSON.parse(out),
      {
        ymd: '2026-04-09',
        start: '2026-04-08T18:30:00.000Z',
        end: '2026-04-09T18:29:59.999Z',
      },
      `Unexpected digestWindow output for TZ=${tz}`,
    );
  }
});
