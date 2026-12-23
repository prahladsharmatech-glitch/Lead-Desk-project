import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, copyFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';
import { getLeadDetail, addLeadNote } from '../server/lib/leads.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS_DIR = join(ROOT, 'server', 'migrations');

function copyMigrations(files, destDir) {
  for (const file of files) {
    copyFileSync(join(MIGRATIONS_DIR, file), join(destDir, file));
  }
}

test('004_backfill_notes_content repairs notes missed by 003 without overwriting valid content', () => {
  const tempMigDir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-'));
  const db = openDb(':memory:');
  const admin = { id: 1, role: 'admin', team: 'sales' };

  try {
    // 1. Apply 001 and 002 (pre-content schema) and insert legacy notes.
    copyMigrations(['001_init.sql', '002_notes.sql'], tempMigDir);
    const ranPre = migrate(db, tempMigDir);
    assert.deepEqual(ranPre, ['001_init.sql', '002_notes.sql']);

    db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)').run(
      1,
      'Asha Rao',
      'asha@test.example',
      'admin',
      'sales',
    );
    db.prepare('INSERT INTO leads (id, name, email, message, team) VALUES (?, ?, ?, ?, ?)').run(
      1,
      'Acme Co',
      'acme@mail.example',
      'Need help',
      'sales',
    );

    const insertLegacy = db.prepare('INSERT INTO notes (id, lead_id, author_id, body, created_at) VALUES (?, ?, ?, ?, ?)');
    insertLegacy.run(1, 1, 1, 'Legacy note one', '2026-04-01T10:00:00.000Z');
    insertLegacy.run(2, 1, 1, 'Legacy note two', '2026-04-01T10:01:00.000Z');

    // 2. Apply 003: demonstrates original bug (content remains NULL).
    copyMigrations(['003_notes_content.sql'], tempMigDir);
    assert.deepEqual(migrate(db, tempMigDir), ['003_notes_content.sql']);
    assert.equal(db.prepare('SELECT content FROM notes WHERE id = 1').get().content, null);
    assert.equal(db.prepare('SELECT content FROM notes WHERE id = 2').get().content, null);

    // Add a note with empty content and populated body, and one with valid non-empty content.
    db.prepare('INSERT INTO notes (id, lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      3,
      1,
      1,
      'Recovered from empty content',
      '',
      '2026-04-01T10:02:00.000Z',
    );
    db.prepare('INSERT INTO notes (id, lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      4,
      1,
      1,
      'Old body text',
      'Valid updated content',
      '2026-04-01T10:03:00.000Z',
    );

    // Verify lead detail shows NULL/empty before migration 004.
    const detailBefore = getLeadDetail(db, admin, 1);
    assert.equal(detailBefore.notes[0].text, null);
    assert.equal(detailBefore.notes[2].text, '');

    // 3. Apply 004 via migrate().
    copyMigrations(['004_backfill_notes_content.sql'], tempMigDir);
    assert.deepEqual(migrate(db, tempMigDir), ['004_backfill_notes_content.sql']);

    const detailAfter = getLeadDetail(db, admin, 1);
    assert.deepEqual(
      detailAfter.notes.map((n) => n.text),
      [
        'Legacy note one',
        'Legacy note two',
        'Recovered from empty content',
        'Valid updated content',
      ],
    );

    // 4. Running migrate() again is a no-op and does not damage data.
    assert.deepEqual(migrate(db, tempMigDir), []);
    // Also re-executing the SQL directly is idempotent.
    db.exec(readFileSync(join(MIGRATIONS_DIR, '004_backfill_notes_content.sql'), 'utf8'));
    assert.deepEqual(
      getLeadDetail(db, admin, 1).notes.map((n) => n.text),
      [
        'Legacy note one',
        'Legacy note two',
        'Recovered from empty content',
        'Valid updated content',
      ],
    );

    // 5. Newly created notes still store and return the expected content.
    const created = addLeadNote(db, admin, 1, 'Fresh note after 004');
    assert.ok(created?.id);
    const noteRow = db.prepare('SELECT body, content FROM notes WHERE id = ?').get(created.id);
    assert.equal(noteRow.body, 'Fresh note after 004');
    assert.equal(noteRow.content, 'Fresh note after 004');
    assert.equal(getLeadDetail(db, admin, 1).notes.at(-1).text, 'Fresh note after 004');
  } finally {
    db.close();
    rmSync(tempMigDir, { recursive: true, force: true });
  }
});

test('all migrations apply cleanly in order on a fresh database', () => {
  const db = openDb(':memory:');
  const ran = migrate(db);
  assert.deepEqual(ran, [
    '001_init.sql',
    '002_notes.sql',
    '003_notes_content.sql',
    '004_backfill_notes_content.sql',
    '005_unique_submission_id.sql',
  ]);
  assert.deepEqual(migrate(db), []);
  db.close();
});
