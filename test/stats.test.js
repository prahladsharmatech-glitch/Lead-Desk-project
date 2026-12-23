import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { istDayBounds, countLeadsToday } from '../server/lib/stats.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function insertLead(db, { name, email = 'lead@mail.example', message = 'Enquiry', team = 'sales', createdAt }) {
  db.prepare('INSERT INTO leads (name, email, message, team, created_at) VALUES (?, ?, ?, ?, ?)').run(
    name,
    email,
    message,
    team,
    new Date(createdAt).toISOString(),
  );
}

test('empty database returns 0', () => {
  const db = openDb(':memory:');
  migrate(db);
  assert.equal(countLeadsToday(db, new Date('2026-04-10T10:00:00.000+05:30')), 0);
});

test('counts today leads and excludes yesterday and tomorrow in IST', () => {
  const db = openDb(':memory:');
  migrate(db);
  const now = new Date('2026-04-10T10:00:00.000+05:30');

  // Yesterday (excluded): 1 ms before today's IST start
  insertLead(db, { name: 'Yesterday End', createdAt: '2026-04-09T23:59:59.999+05:30' });
  // Today exact start boundary (included)
  insertLead(db, { name: 'Today Start', createdAt: '2026-04-10T00:00:00.000+05:30' });
  // Today early morning IST (previous UTC calendar day 2026-04-09, included)
  insertLead(db, { name: 'Early IST', createdAt: '2026-04-10T01:15:00.000+05:30' });
  // Today late night IST (included)
  insertLead(db, { name: 'Late IST', createdAt: '2026-04-10T23:50:00.000+05:30' });
  // Today exact end boundary (included)
  insertLead(db, { name: 'Today End', createdAt: '2026-04-10T23:59:59.999+05:30' });
  // Tomorrow exact start boundary (excluded)
  insertLead(db, { name: 'Tomorrow Start', createdAt: '2026-04-11T00:00:00.000+05:30' });

  assert.equal(countLeadsToday(db, now), 4);
});

test('date transition updates count without restart', () => {
  const db = openDb(':memory:');
  migrate(db);

  insertLead(db, { name: 'Day 1 Lead', createdAt: '2026-04-10T23:59:00.000+05:30' });
  insertLead(db, { name: 'Day 2 Lead', createdAt: '2026-04-11T00:01:00.000+05:30' });

  assert.equal(countLeadsToday(db, new Date('2026-04-10T23:59:30.000+05:30')), 1);
  assert.equal(countLeadsToday(db, new Date('2026-04-11T00:05:00.000+05:30')), 1);
  assert.equal(countLeadsToday(db, new Date('2026-04-12T09:00:00.000+05:30')), 0);
});

test('count is shared across separate instances and survives restarts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-stats-'));
  const dbPath = join(dir, 'test.db');

  try {
    // Instance A creates database and inserts 2 leads
    const dbA = openDb(dbPath);
    migrate(dbA);
    const now = new Date('2026-04-10T12:00:00.000+05:30');
    insertLead(dbA, { name: 'From A1', createdAt: '2026-04-10T09:00:00.000+05:30' });
    insertLead(dbA, { name: 'From A2', createdAt: '2026-04-10T10:00:00.000+05:30' });

    // Instance B (separate connection) sees Instance A's leads and adds 1 more
    const dbB = openDb(dbPath);
    assert.equal(countLeadsToday(dbB, now), 2);
    insertLead(dbB, { name: 'From B1', createdAt: '2026-04-10T11:00:00.000+05:30' });
    assert.equal(countLeadsToday(dbA, now), 3);

    // Simulate restart: close both connections and open a fresh one
    dbA.close();
    dbB.close();
    const dbRestarted = openDb(dbPath);
    assert.equal(countLeadsToday(dbRestarted, now), 3);
    dbRestarted.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('istDayBounds produces identical UTC boundaries regardless of server TZ', () => {
  const timezones = ['UTC', 'Asia/Kolkata', 'America/New_York', 'Asia/Tokyo'];
  const script = `
    import { istDayBounds } from './server/lib/stats.js';
    const b = istDayBounds(new Date('2026-04-10T02:00:00.000+05:30'));
    console.log(JSON.stringify({ ymd: b.ymd, start: b.start.toISOString(), end: b.end.toISOString() }));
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
        ymd: '2026-04-10',
        start: '2026-04-09T18:30:00.000Z',
        end: '2026-04-10T18:29:59.999Z',
      },
      `Unexpected istDayBounds output for TZ=${tz}`,
    );
  }
});
