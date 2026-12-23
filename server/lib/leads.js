import { leadScope } from './access.js';

export function listLeads(db, user) {
  const scope = leadScope(user);
  return db
    .prepare(
      `SELECT
         leads.*,
         owner.name AS owner_name,
         COALESCE(n.notes_count, 0) AS notes_count
       FROM leads
       LEFT JOIN users AS owner ON owner.id = leads.owner_id
       LEFT JOIN (
         SELECT lead_id, COUNT(*) AS notes_count
         FROM notes
         GROUP BY lead_id
       ) AS n ON n.lead_id = leads.id
       WHERE ${scope.where}
       ORDER BY leads.created_at DESC`,
    )
    .all(...scope.params);
}

export function findAccessibleLead(db, user, id, columns = 'leads.*') {
  const scope = leadScope(user);
  return (
    db
      .prepare(`SELECT ${columns} FROM leads WHERE leads.id = ? AND (${scope.where})`)
      .get(Number(id), ...scope.params) ?? null
  );
}

export function getLeadDetail(db, user, id) {
  const lead = findAccessibleLead(db, user, id, 'leads.*');
  if (!lead) return null;

  const notes = db
    .prepare(
      `SELECT notes.id, notes.content AS text, notes.created_at, users.name AS author
       FROM notes JOIN users ON users.id = notes.author_id
       WHERE notes.lead_id = ? ORDER BY notes.created_at`,
    )
    .all(lead.id);

  return { ...lead, notes };
}

export function addLeadNote(db, user, id, text) {
  const lead = findAccessibleLead(db, user, id, 'leads.id');
  if (!lead) return null;

  const result = db
    .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
    .run(lead.id, user.id, text, text);
  return { id: Number(result.lastInsertRowid) };
}

export async function createLead(db, mailer, { name, email, phone, message, team, submission_id } = {}) {
  const trimmedName = name.trim();
  const trimmedEmail = email.trim();
  const trimmedMessage = message.trim();
  const leadTeam = team === 'accounts' ? 'accounts' : 'sales';
  const submissionId = typeof submission_id === 'string' && submission_id.trim() ? submission_id.trim() : null;

  let leadId;
  let created = false;

  if (submissionId) {
    const result = db
      .prepare(
        `INSERT INTO leads (name, email, phone, message, team, submission_id)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (submission_id) WHERE submission_id IS NOT NULL DO NOTHING`,
      )
      .run(trimmedName, trimmedEmail, phone ?? null, trimmedMessage, leadTeam, submissionId);

    if (result.changes === 1) {
      leadId = Number(result.lastInsertRowid);
      created = true;
    } else {
      const existing = db.prepare('SELECT id FROM leads WHERE submission_id = ?').get(submissionId);
      leadId = existing.id;
      created = false;
    }
  } else {
    const result = db
      .prepare('INSERT INTO leads (name, email, phone, message, team, submission_id) VALUES (?, ?, ?, ?, ?, NULL)')
      .run(trimmedName, trimmedEmail, phone ?? null, trimmedMessage, leadTeam);
    leadId = Number(result.lastInsertRowid);
    created = true;
  }

  if (created) {
    await mailer.send({
      to: trimmedEmail,
      subject: 'Thanks for your enquiry',
      body: `Hi ${trimmedName}, thanks for getting in touch. Our ${leadTeam} team will reply shortly.`,
    });
  }

  return { id: leadId, created };
}
