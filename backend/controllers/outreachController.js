const db = require('../config/db');
const { send: sendMail } = require('../config/mailer');
const { DEFAULT_SUBJECT, DEFAULT_BODY, SIGNATURE_HTML } = require('../config/outreachTemplate');

exports.getAll = async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM outreach_leads ORDER BY next_followup_date IS NULL, next_followup_date, created_at DESC');
    res.json(rows);
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getTemplate = (req, res) => {
  res.json({ subject: DEFAULT_SUBJECT, body_html: DEFAULT_BODY });
};

exports.create = async (req, res) => {
  const { club_name, contact_name, contact_email } = req.body;
  if (!club_name || !contact_email) return res.status(400).json({ message: 'Naziv kluba i email su obavezni' });
  try {
    const [result] = await db.query(
      'INSERT INTO outreach_leads (club_name, contact_name, contact_email, created_by) VALUES (?,?,?,?)',
      [club_name, contact_name || null, contact_email, req.user.id]
    );
    res.status(201).json({ id: result.insertId });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.update = async (req, res) => {
  const { status, notes, next_followup_date } = req.body;
  try {
    const [[lead]] = await db.query('SELECT id FROM outreach_leads WHERE id=?', [req.params.id]);
    if (!lead) return res.status(404).json({ message: 'Lead nije pronađen' });
    await db.query(
      'UPDATE outreach_leads SET status=COALESCE(?,status), notes=?, next_followup_date=? WHERE id=?',
      [status || null, notes || null, next_followup_date || null, req.params.id]
    );
    res.json({ message: 'Lead ažuriran' });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.remove = async (req, res) => {
  try {
    await db.query('DELETE FROM outreach_leads WHERE id=?', [req.params.id]);
    res.json({ message: 'Lead obrisan' });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.sendOutreach = async (req, res) => {
  const { subject, body_html } = req.body;
  if (!subject || !body_html) return res.status(400).json({ message: 'Naslov i tekst maila su obavezni' });
  try {
    const [[lead]] = await db.query('SELECT * FROM outreach_leads WHERE id=?', [req.params.id]);
    if (!lead) return res.status(404).json({ message: 'Lead nije pronađen' });

    const html = body_html + SIGNATURE_HTML;
    const result = await sendMail({ to: lead.contact_email, subject, html, tags: ['outreach-' + lead.id] });

    await db.query(
      `UPDATE outreach_leads SET last_sent_at=NOW(), last_message_id=?, status=IF(status='new','contacted',status) WHERE id=?`,
      [result.messageId || null, lead.id]
    );
    res.json({ message: 'Mail poslan' });
  } catch (err) {
    console.error('Outreach send error:', err.message);
    res.status(500).json({ message: 'Slanje nije uspjelo: ' + err.message });
  }
};

// Javna ruta - Brevo poziva ovo spolja kad se transakcioni mail otvori.
// Ne zahtijeva auth; mora uvijek vratiti 200 (Brevo isključuje webhook posle previše grešaka).
exports.brevoWebhook = async (req, res) => {
  try {
    const events = Array.isArray(req.body) ? req.body : [req.body];
    for (const ev of events) {
      if (!ev || ev.event !== 'opened') continue;
      console.log('[outreach webhook] opened event:', JSON.stringify(ev));

      // Primarno poredi preko message-id (tačan, nezavisan od formata taga).
      const msgId = ev['message-id'] || ev.message_id || ev.messageId;
      if (msgId) {
        const [r] = await db.query('UPDATE outreach_leads SET opened_at = COALESCE(opened_at, NOW()) WHERE last_message_id=?', [msgId]);
        if (r.affectedRows > 0) continue;
      }

      // Fallback preko taga - Brevo ga ponekad šalje kao niz, a ponekad kao JSON-string niza.
      let tag = ev.tag;
      if (!tag && ev.tags) {
        if (Array.isArray(ev.tags)) tag = ev.tags[0];
        else if (typeof ev.tags === 'string') {
          try { const parsed = JSON.parse(ev.tags); tag = Array.isArray(parsed) ? parsed[0] : ev.tags; }
          catch { tag = ev.tags; }
        }
      }
      if (!tag || !String(tag).startsWith('outreach-')) continue;
      const leadId = Number(String(tag).slice('outreach-'.length));
      if (!leadId) continue;
      await db.query('UPDATE outreach_leads SET opened_at = COALESCE(opened_at, NOW()) WHERE id=?', [leadId]);
    }
  } catch (err) {
    console.error('Outreach webhook error:', err.message);
  }
  res.sendStatus(200);
};
