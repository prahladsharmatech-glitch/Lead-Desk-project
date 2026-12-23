import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { listLeads } from '../server/lib/leads.js';

function seedFixture(db) {
  const insertUser = db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)');
  insertUser.run(1, 'Asha Rao', 'asha@test.example', 'admin', 'sales');
  insertUser.run(2, 'Kabir Singh', 'kabir@test.example', 'member', 'sales');
  insertUser.run(3, 'Other Sales', 'other@test.example', 'member', 'sales');
  insertUser.run(4, 'Neha Iyer', 'neha@test.example', 'member', 'accounts');

  const insertLead = db.prepare(
    'INSERT INTO leads (id, name, email, phone, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare(
    'INSERT INTO notes (lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?)',
  );

  // Lead 1: sales, owned by Kabir, 3 notes
  insertLead.run(1, 'Lead One', 'one@mail.example', '9800000001', 'Msg 1', 'sales', 2, '2026-04-10T10:00:00.000Z');
  insertNote.run(1, 2, 'Note 1', 'Note 1', '2026-04-10T10:01:00.000Z');
  insertNote.run(1, 2, 'Note 2', 'Note 2', '2026-04-10T10:02:00.000Z');
  insertNote.run(1, 1, 'Note 3', 'Note 3', '2026-04-10T10:03:00.000Z');

  // Lead 2: sales, unassigned, 0 notes
  insertLead.run(2, 'Lead Two', 'two@mail.example', null, 'Msg 2', 'sales', null, '2026-04-10T11:00:00.000Z');

  // Lead 3: sales, owned by Other Sales, 1 note
  insertLead.run(3, 'Lead Three', 'three@mail.example', null, 'Msg 3', 'sales', 3, '2026-04-10T12:00:00.000Z');
  insertNote.run(3, 3, 'Private note', 'Private note', '2026-04-10T12:01:00.000Z');

  // Lead 4: accounts, owned by Neha, 2 notes
  insertLead.run(4, 'Lead Four', 'four@mail.example', null, 'Msg 4', 'accounts', 4, '2026-04-10T13:00:00.000Z');
  insertNote.run(4, 4, 'Acc note 1', 'Acc note 1', '2026-04-10T13:01:00.000Z');
  insertNote.run(4, 4, 'Acc note 2', 'Acc note 2', '2026-04-10T13:02:00.000Z');
}

test('listLeads returns all fields, owner_name, notes_count, and no duplicates', () => {
  const db = openDb(':memory:');
  migrate(db);
  seedFixture(db);

  const rows = listLeads(db, { id: 1, role: 'admin', team: 'sales' });

  assert.equal(rows.length, 4);
  // Ordered by created_at DESC
  assert.deepEqual(
    rows.map((r) => r.id),
    [4, 3, 2, 1],
  );

  const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(byId[1].owner_name, 'Kabir Singh');
  assert.equal(byId[1].notes_count, 3);
  assert.equal(byId[1].phone, '9800000001');
  assert.equal(byId[1].message, 'Msg 1');

  assert.equal(byId[2].owner_name, null);
  assert.equal(byId[2].notes_count, 0);

  assert.equal(byId[3].owner_name, 'Other Sales');
  assert.equal(byId[3].notes_count, 1);

  assert.equal(byId[4].owner_name, 'Neha Iyer');
  assert.equal(byId[4].notes_count, 2);
});

test('listLeads preserves member team-based filtering', () => {
  const db = openDb(':memory:');
  migrate(db);
  seedFixture(db);

  const salesMemberRows = listLeads(db, { id: 2, role: 'member', team: 'sales' });
  assert.deepEqual(
    salesMemberRows.map((r) => r.id),
    [2, 1],
  );

  const accountsMemberRows = listLeads(db, { id: 4, role: 'member', team: 'accounts' });
  assert.deepEqual(
    accountsMemberRows.map((r) => r.id),
    [4],
  );
});

test('listLeads executes exactly 1 SQL query even with 400 leads', () => {
  const db = openDb(':memory:');
  migrate(db);

  const insertUser = db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)');
  insertUser.run(1, 'Asha Rao', 'asha@test.example', 'admin', 'sales');
  insertUser.run(2, 'Ravi Menon', 'ravi@test.example', 'manager', 'sales');
  insertUser.run(3, 'Meera Shah', 'meera@test.example', 'manager', 'accounts');

  const insertLead = db.prepare(
    'INSERT INTO leads (name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const insertNote = db.prepare('INSERT INTO notes (lead_id, author_id, body, content, created_at) VALUES (?, ?, ?, ?, ?)');

  const base = Date.now();
  for (let i = 0; i < 400; i++) {
    const team = i % 3 === 0 ? 'accounts' : 'sales';
    const owners = team === 'sales' ? [2, null] : [3, null];
    const ownerId = owners[i % owners.length];
    const created = new Date(base - i * 60_000).toISOString();
    const { lastInsertRowid } = insertLead.run(`Lead ${i}`, `l${i}@mail.example`, 'Msg', team, ownerId, created);
    for (let n = 0; n < i % 3; n++) {
      insertNote.run(lastInsertRowid, team === 'sales' ? 2 : 3, `Note ${n}`, `Note ${n}`, created);
    }
  }

  let queryCount = 0;
  const origPrepare = db.prepare.bind(db);
  db.prepare = (sql) => {
    queryCount += 1;
    return origPrepare(sql);
  };

  const rows = listLeads(db, { id: 1, role: 'admin', team: 'sales' });

  assert.equal(rows.length, 400);
  assert.equal(queryCount, 1);
  // Ensure no duplicate lead IDs
  assert.equal(new Set(rows.map((r) => r.id)).size, 400);
  // Spot check counts match i % 3 (most recent lead is i = 0 -> 0 notes, i = 1 -> 1 note, i = 2 -> 2 notes)
  assert.equal(rows[0].notes_count, 0);
  assert.equal(rows[1].notes_count, 1);
  assert.equal(rows[2].notes_count, 2);
});
