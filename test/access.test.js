import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, migrate } from '../server/db.js';
import { leadScope } from '../server/lib/access.js';
import { listLeads, getLeadDetail, addLeadNote } from '../server/lib/leads.js';

function createFixture() {
  const db = openDb(':memory:');
  migrate(db);

  const insertUser = db.prepare('INSERT INTO users (id, name, email, role, team) VALUES (?, ?, ?, ?, ?)');
  insertUser.run(1, 'Asha Rao', 'asha@test.example', 'admin', 'sales');
  insertUser.run(2, 'Ravi Menon', 'ravi@test.example', 'manager', 'sales');
  insertUser.run(3, 'Meera Shah', 'meera@test.example', 'manager', 'accounts');
  insertUser.run(4, 'Kabir Singh', 'kabir@test.example', 'member', 'sales');
  insertUser.run(5, 'Neha Iyer', 'neha@test.example', 'member', 'accounts');

  const insertLead = db.prepare(
    'INSERT INTO leads (id, name, email, message, team, owner_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
  );
  // Sales leads
  insertLead.run(1, 'Sales Assigned to Ravi', 's1@mail.example', 'Hello', 'sales', 2, '2026-04-10T10:00:00.000Z');
  insertLead.run(2, 'Sales Assigned to Kabir', 's2@mail.example', 'Hello', 'sales', 4, '2026-04-10T11:00:00.000Z');
  insertLead.run(3, 'Sales Unassigned', 's3@mail.example', 'Hello', 'sales', null, '2026-04-10T12:00:00.000Z');
  // Accounts leads
  insertLead.run(4, 'Accounts Assigned to Meera', 'a1@mail.example', 'Invoice', 'accounts', 3, '2026-04-10T13:00:00.000Z');
  insertLead.run(5, 'Accounts Assigned to Neha', 'a2@mail.example', 'Payment', 'accounts', 5, '2026-04-10T14:00:00.000Z');

  return {
    db,
    admin: { id: 1, role: 'admin', team: 'sales' },
    salesManager: { id: 2, role: 'manager', team: 'sales' },
    accountsManager: { id: 3, role: 'manager', team: 'accounts' },
    salesMember: { id: 4, role: 'member', team: 'sales' },
    accountsMember: { id: 5, role: 'member', team: 'accounts' },
  };
}

test('leadScope restricts managers to their own team', () => {
  assert.deepEqual(leadScope({ id: 1, role: 'admin', team: 'sales' }), { where: '1 = 1', params: [] });
  assert.deepEqual(leadScope({ id: 2, role: 'manager', team: 'sales' }), { where: 'leads.team = ?', params: ['sales'] });
  assert.deepEqual(leadScope({ id: 3, role: 'manager', team: 'accounts' }), {
    where: 'leads.team = ?',
    params: ['accounts'],
  });
  assert.deepEqual(leadScope({ id: 4, role: 'member', team: 'sales' }), {
    where: 'leads.team = ? AND (leads.owner_id = ? OR leads.owner_id IS NULL)',
    params: ['sales', 4],
  });
});

test('sales manager can only list and view sales leads, not accounts leads', () => {
  const { db, salesManager } = createFixture();

  const rows = listLeads(db, salesManager);
  assert.deepEqual(
    rows.map((l) => l.id),
    [3, 2, 1],
  );

  // Permitted sales leads remain accessible
  assert.equal(getLeadDetail(db, salesManager, 1)?.id, 1);
  assert.equal(getLeadDetail(db, salesManager, 2)?.id, 2);
  assert.equal(getLeadDetail(db, salesManager, 3)?.id, 3);

  // Accounts leads are inaccessible (returns null -> 404, same as missing lead)
  assert.equal(getLeadDetail(db, salesManager, 4), null);
  assert.equal(getLeadDetail(db, salesManager, 5), null);
});

test('sales manager cannot add notes to accounts leads and no note is persisted', () => {
  const { db, salesManager } = createFixture();

  const denied = addLeadNote(db, salesManager, 4, 'Unauthorized note');
  assert.equal(denied, null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = 4').get().n, 0);

  // Permitted sales lead accepts notes
  const allowed = addLeadNote(db, salesManager, 2, 'Sales follow-up');
  assert.ok(allowed?.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = 2').get().n, 1);
});

test('accounts users retain legitimate access to accounts leads only', () => {
  const { db, accountsManager, accountsMember } = createFixture();

  assert.deepEqual(
    listLeads(db, accountsManager).map((l) => l.id),
    [5, 4],
  );
  assert.equal(getLeadDetail(db, accountsManager, 4)?.id, 4);
  assert.ok(addLeadNote(db, accountsManager, 5, 'Accounts note')?.id);
  assert.equal(getLeadDetail(db, accountsManager, 1), null);
  assert.equal(addLeadNote(db, accountsManager, 1, 'Blocked note'), null);

  assert.deepEqual(
    listLeads(db, accountsMember).map((l) => l.id),
    [5],
  );
  assert.equal(getLeadDetail(db, accountsMember, 5)?.id, 5);
  assert.equal(getLeadDetail(db, accountsMember, 4), null);
  assert.equal(getLeadDetail(db, accountsMember, 1), null);
});

test('member cannot view or add notes to another member lead or another team lead', () => {
  const { db, salesMember } = createFixture();

  assert.equal(getLeadDetail(db, salesMember, 1), null);
  assert.equal(addLeadNote(db, salesMember, 1, 'Blocked'), null);
  assert.equal(getLeadDetail(db, salesMember, 4), null);
  assert.equal(addLeadNote(db, salesMember, 4, 'Blocked'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0);

  // Assigned to self and unassigned remain accessible
  assert.equal(getLeadDetail(db, salesMember, 2)?.id, 2);
  assert.equal(getLeadDetail(db, salesMember, 3)?.id, 3);
  assert.ok(addLeadNote(db, salesMember, 2, 'Own lead note')?.id);
});

test('admin retains full access across all teams', () => {
  const { db, admin } = createFixture();

  assert.deepEqual(
    listLeads(db, admin).map((l) => l.id),
    [5, 4, 3, 2, 1],
  );
  assert.equal(getLeadDetail(db, admin, 1)?.id, 1);
  assert.equal(getLeadDetail(db, admin, 4)?.id, 4);
  assert.ok(addLeadNote(db, admin, 4, 'Admin note on accounts lead')?.id);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes WHERE lead_id = 4').get().n, 1);
});

test('missing lead IDs return null consistently for list/detail/notes', () => {
  const { db, admin, salesManager } = createFixture();

  assert.equal(getLeadDetail(db, admin, 9999), null);
  assert.equal(addLeadNote(db, admin, 9999, 'Ghost note'), null);
  assert.equal(getLeadDetail(db, salesManager, 9999), null);
  assert.equal(addLeadNote(db, salesManager, 9999, 'Ghost note'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notes').get().n, 0);
});
