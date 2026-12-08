const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const { send: sendMail } = require('../config/mailer');
const { escapeHtml } = require('../config/emailTemplates');

const SUBJECT_MAP = {
  support: 'Tehnička podrška',
  sales: 'Prodaja i pretplata',
  billing: 'Naplata i fakture',
  feature: 'Prijedlog funkcije',
  other: 'Ostalo',
};

// Public, unauthenticated form - without this it can be used to spam
// info@klavioclub.com or abuse the replyTo field at volume.
const contactLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Previše poruka. Pokušajte ponovo za nekoliko minuta.' }
});

router.post('/', contactLimiter, async (req, res) => {
  const { name, email, subject, message } = req.body;
  if (!name || !email || !message)
    return res.status(400).json({ message: 'Molimo popunite sva obavezna polja.' });

  const subjectLabel = SUBJECT_MAP[subject] || subject || 'Nije navedeno';

  try {
    await sendMail({
      to: process.env.MAIL_USER || 'info@klavioclub.com',
      replyTo: `${name} <${email}>`,
      subject: `[Klavio Kontakt] ${subjectLabel} - ${name}`,
      text: `Nova kontakt poruka\n\nIme: ${name}\nE-mail: ${email}\nPredmet: ${subjectLabel}\n\n${message}`,
      html: `<!DOCTYPE html><html><body style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;">
        <h2 style="color:#111827;border-bottom:2px solid #e2e8f0;padding-bottom:8px;">Nova kontakt poruka</h2>
        <p style="margin:6px 0;"><strong>Ime:</strong> ${escapeHtml(name)}</p>
        <p style="margin:6px 0;"><strong>E-mail:</strong> <a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a></p>
        <p style="margin:6px 0;"><strong>Predmet:</strong> ${escapeHtml(subjectLabel)}</p>
        <hr style="border:none;border-top:1px solid #e2e8f0;margin:16px 0;">
        <p style="margin:0 0 8px;"><strong>Poruka:</strong></p>
        <p style="white-space:pre-wrap;color:#374151;background:#f8fafc;padding:12px;border-radius:6px;">${escapeHtml(message)}</p>
      </body></html>`,
    });
    res.json({ message: 'Poruka uspješno poslana! Odgovorit ćemo u roku od 24 sata.' });
  } catch (err) {
    console.error('Contact mail error:', err.message);
    res.status(500).json({ message: 'Greška pri slanju. Kontaktirajte nas direktno na info@klavioclub.com' });
  }
});

module.exports = router;
