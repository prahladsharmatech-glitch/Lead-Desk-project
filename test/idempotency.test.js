import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { createLead } from '../server/lib/leads.js';
import { createMailer } from '../server/lib/mailer.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS_DIR = join(ROOT, 'server', 'migrations');

function setup() {
  const db = openDb(':memory:');
  migrate(db);
  const mailer = createMailer(db, { delayMs: 5 });
  return { db, mailer };
}

test('first submission creates one lead and one email; retry returns existing lead without extra email', async () => {
  const { db, mailer } = setup();
  const payload = {
    name: 'Asha Rao',
    email: 'asha@mail.example',
    phone: '9800000001',
    message: 'Need a quote',
    team: 'sales',
    submission_id: 'sub-uuid-001',
  };

  const first = await createLead(db, mailer, payload);
  assert.equal(first.created, true);

  const retry = await createLead(db, mailer, payload);
  assert.equal(retry.created, false);
  assert.equal(retry.id, first.id);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  db.close();
});

test('concurrent duplicate submissions create only one lead and one outbox email', async () => {
  const { db, mailer } = setup();
  const payload = {
    name: 'Mobile User',
    email: 'mobile@mail.example',
    message: 'Double tapped Send',
    team: 'accounts',
    submission_id: 'sub-uuid-concurrent',
  };

  const [r1, r2] = await Promise.all([createLead(db, mailer, payload), createLead(db, mailer, payload)]);

  assert.equal(r1.id, r2.id);
  assert.equal([r1.created, r2.created].filter(Boolean).length, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 1);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 1);
  db.close();
});

test('different submission IDs create separate leads and separate emails', async () => {
  const { db, mailer } = setup();

  const a = await createLead(db, mailer, {
    name: 'User A',
    email: 'a@mail.example',
    message: 'First enquiry',
    submission_id: 'sub-uuid-a',
  });
  const b = await createLead(db, mailer, {
    name: 'User B',
    email: 'b@mail.example',
    message: 'Second enquiry',
    submission_id: 'sub-uuid-b',
  });

  assert.notEqual(a.id, b.id);
  assert.equal(a.created, true);
  assert.equal(b.created, true);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  db.close();
});

test('requests without submission_id remain backward compatible and allow multiple NULLs', async () => {
  const { db, mailer } = setup();

  const a = await createLead(db, mailer, { name: 'Legacy 1', email: 'l1@mail.example', message: 'Hi 1' });
  const b = await createLead(db, mailer, { name: 'Legacy 2', email: 'l2@mail.example', message: 'Hi 2' });

  assert.notEqual(a.id, b.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads WHERE submission_id IS NULL').get().n, 2);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n, 2);
  db.close();
});

test('failed lead insert does not send a thank-you email', async () => {
  const { db } = setup();
  let emailSent = false;
  const spyMailer = {
    async send() {
      emailSent = true;
    },
  };

  // Force an insert failure using a CHECK-free DB trigger on leads
  db.exec(`CREATE TRIGGER fail_lead_insert BEFORE INSERT ON leads BEGIN SELECT RAISE(ABORT, 'simulated failure'); END;`);

  await assert.rejects(
    () =>
      createLead(db, spyMailer, {
        name: 'Fail User',
        email: 'fail@mail.example',
        message: 'Should fail',
        submission_id: 'sub-uuid-fail',
      }),
    /simulated failure/,
  );

  assert.equal(emailSent, false);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads').get().n, 0);
  db.close();
});

test('005_unique_submission_id fails safely without deleting data when pre-existing duplicates exist', () => {
  const tempMigDir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-005-'));
  const db = openDb(':memory:');

  try {
    for (const f of ['001_init.sql', '002_notes.sql', '003_notes_content.sql', '004_backfill_notes_content.sql']) {
      copyFileSync(join(MIGRATIONS_DIR, f), join(tempMigDir, f));
    }
    migrate(db, tempMigDir);

    // Pre-existing duplicate non-NULL submission_id (reproduces the original vulnerability before 005)
    db.prepare('INSERT INTO leads (name, email, message, submission_id) VALUES (?, ?, ?, ?)').run(
      'Dup 1',
      'd@mail.example',
      'Hi',
      'dup-id',
    );
    db.prepare('INSERT INTO leads (name, email, message, submission_id) VALUES (?, ?, ?, ?)').run(
      'Dup 2',
      'd@mail.example',
      'Hi',
      'dup-id',
    );

    copyFileSync(join(MIGRATIONS_DIR, '005_unique_submission_id.sql'), join(tempMigDir, '005_unique_submission_id.sql'));
    assert.throws(() => migrate(db, tempMigDir), /005_unique_submission_id\.sql failed.*UNIQUE constraint failed/i);

    // Existing rows are preserved (rolled back, not deleted)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM leads WHERE submission_id = ?').get('dup-id').n, 2);
  } finally {
    db.close();
    rmSync(tempMigDir, { recursive: true, force: true });
  }
});
