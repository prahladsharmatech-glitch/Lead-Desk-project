import express from 'express';
import { createMailer } from './lib/mailer.js';
import { runDigest } from './lib/digest.js';
import { countLeadsToday } from './lib/stats.js';
import { listLeads, getLeadDetail, addLeadNote, createLead } from './lib/leads.js';

const TEAMS = ['sales', 'accounts'];

export function createApp({ db, mailer = createMailer(db), clock = () => new Date() } = {}) {
  const app = express();
  app.use(express.json());

  function currentUser(req) {
    const id = Number(req.get('x-user-id'));
    if (!id) return null;
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id) ?? null;
  }

  function requireUser(req, res, next) {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  }

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.get('/api/users', (req, res) => {
    res.json(db.prepare('SELECT id, name, role, team FROM users ORDER BY id').all());
  });

  // Public enquiry form.
  app.post('/api/leads', async (req, res) => {
    const { name, email, phone, message, team, submission_id } = req.body ?? {};
    if (!name?.trim() || !email?.includes('@') || !message?.trim()) {
      return res.status(400).json({ error: 'Name, a valid email and a message are required' });
    }
    const leadTeam = TEAMS.includes(team) ? team : 'sales';
    const { id, created } = await createLead(db, mailer, {
      name,
      email,
      phone,
      message,
      team: leadTeam,
      submission_id,
    });
    res.status(created ? 201 : 200).json({ id });
  });

  app.get('/api/stats', (req, res) => {
    res.json({ leadsToday: countLeadsToday(db, clock()) });
  });

  app.get('/api/leads', requireUser, (req, res) => {
    res.json(listLeads(db, req.user));
  });

  app.get('/api/leads/:id', requireUser, (req, res) => {
    const lead = getLeadDetail(db, req.user, req.params.id);
    if (!lead) return res.status(404).json({ error: 'Lead not found' });
    res.json(lead);
  });

  app.post('/api/leads/:id/notes', requireUser, (req, res) => {
    const text = req.body?.text?.trim();
    if (!text) return res.status(400).json({ error: 'Note text is required' });

    const note = addLeadNote(db, req.user, req.params.id, text);
    if (!note) return res.status(404).json({ error: 'Lead not found' });
    res.status(201).json(note);
  });

  // Called by the scheduler every morning at 9:00 AM IST.
  app.post('/api/internal/digest', async (req, res) => {
    res.json(await runDigest(db, mailer, clock()));
  });

  return app;
}
