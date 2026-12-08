const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const crypto = require('crypto');
const db = require('../config/db');
const { send: sendMail } = require('../config/mailer');
const { newClubNotificationHtml } = require('../config/emailTemplates');
const { verifyEmailHtml, welcomeEmailHtml, inviteEmailHtml, resetPasswordEmailHtml } = require('../config/emailTemplateStore');
const { imageFileFilter } = require('../middleware/imageUpload');
const { uploadToR2, deleteFromR2, keyFromUrl } = require('../config/r2');
const { detectImageType } = require('../utils/fileSignature');

exports.avatarUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: imageFileFilter
});

exports.login = async (req, res) => {
  const { email, password } = req.body;
  try {
    const [rows] = await db.query('SELECT * FROM users WHERE email = ? AND is_active = TRUE', [email]);
    if (!rows.length) return res.status(401).json({ message: 'Pogrešan email ili lozinka' });

    const user = rows[0];
    const valid = await bcrypt.compare(password, user.password_hash);
    if (!valid) return res.status(401).json({ message: 'Pogrešan email ili lozinka' });
    if (user.email_verified === 0) return res.status(403).json({ message: 'Molimo potvrdite vašu e-mail adresu. Provjerite inbox.' });

    // Fetch club branding + subscription plan for non-super_admin users
    let club = null;
    if (user.club_id) {
      const [clubRows] = await db.query(
        `SELECT c.*, COALESCE(cs.plan, 'starter') AS plan, cs.status AS sub_status
         FROM clubs c LEFT JOIN club_subscriptions cs ON cs.club_id = c.id
         WHERE c.id = ?`,
        [user.club_id]
      );
      club = clubRows[0] || null;
    }

    // Fetch selection for coaches
    let selectionId = null;
    let selection = null;
    let selections = []; // every selection this person belongs to (primary + additional)
    let memberId = null;
    let coachId = null;
    if (user.role === 'coach' && user.club_id) {
      const [coachRows] = await db.query(
        'SELECT c.id, c.selection_id, s.name as selection_name FROM coaches c LEFT JOIN selections s ON c.selection_id = s.id WHERE c.user_id = ? AND c.club_id = ?',
        [user.id, user.club_id]
      );
      if (coachRows.length && coachRows[0].selection_id) {
        selectionId = coachRows[0].selection_id;
        selection = { id: selectionId, name: coachRows[0].selection_name };
      }
      if (coachRows.length) {
        coachId = coachRows[0].id;
        const [rows] = await db.query(
          'SELECT s.id, s.name FROM coach_selections cs JOIN selections s ON s.id = cs.selection_id WHERE cs.coach_id = ? ORDER BY s.name',
          [coachRows[0].id]
        );
        selections = rows;
      }
    }

    if (user.role === 'member' && user.club_id) {
      const [memberRows] = await db.query(
        'SELECT m.id, m.selection_id, s.name as selection_name FROM members m LEFT JOIN selections s ON m.selection_id = s.id WHERE m.user_id = ? AND m.club_id = ?',
        [user.id, user.club_id]
      );
      if (memberRows.length && memberRows[0].selection_id) {
        selectionId = memberRows[0].selection_id;
        selection = { id: selectionId, name: memberRows[0].selection_name };
      }
      if (memberRows.length) {
        memberId = memberRows[0].id;
        const [rows] = await db.query(
          'SELECT s.id, s.name FROM member_selections ms JOIN selections s ON s.id = ms.selection_id WHERE ms.member_id = ? ORDER BY s.name',
          [memberRows[0].id]
        );
        selections = rows;
      }
    }

    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, name: user.name, club_id: user.club_id || null, selection_id: selectionId },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN }
    );

    res.json({
      token,
      user: { id: user.id, name: user.name, email: user.email, role: user.role, club_id: user.club_id || null, avatar_url: user.avatar_url || null, member_id: memberId, coach_id: coachId },
      club,
      selection,
      selections
    });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.register = async (req, res) => {
  const { club_name, club_city, admin_name, email, password } = req.body;
  if (!club_name || !admin_name || !email || !password)
    return res.status(400).json({ message: 'Popunite sva obavezna polja' });
  if (password.length < 8)
    return res.status(400).json({ message: 'Lozinka mora imati najmanje 8 karaktera' });
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    const [existing] = await conn.query('SELECT id FROM users WHERE email = ?', [email]);
    if (existing.length) { await conn.rollback(); return res.status(400).json({ message: 'Email već postoji' }); }

    const slug = club_name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
    const [clubResult] = await conn.query(
      'INSERT INTO clubs (name, slug, city, is_active) VALUES (?, ?, ?, 1)',
      [club_name, slug + '-' + Date.now(), club_city || null]
    );
    const clubId = clubResult.insertId;

    const password_hash = await bcrypt.hash(password, 10);
    const verificationToken = crypto.randomBytes(32).toString('hex');
    const verificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

    // club + admin user + starter subscription must all land together - a
    // failure partway through (e.g. a concurrent signup winning the same
    // email) used to leave a club row permanently orphaned with no admin.
    await conn.query(
      "INSERT INTO users (name, email, password_hash, role, club_id, is_active, email_verified, verification_token, verification_expires, token_purpose) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?, 'verify')",
      [admin_name, email, password_hash, 'admin', clubId, verificationToken, verificationExpires]
    );

    await conn.query(
      `INSERT INTO club_subscriptions (club_id, plan, status, price, billing_cycle)
       VALUES (?, 'starter', 'active', 0, 'monthly')
       ON DUPLICATE KEY UPDATE plan='starter', status='active'`,
      [clubId]
    );
    await conn.commit();

    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const verifyLink = `${appUrl}/api/auth/verify-email?token=${verificationToken}`;

    try {
      await sendMail({
        to: email,
        subject: 'Potvrdite vašu e-mail adresu – Klavio',
        text: [
          `Dobrodošli u Klavio, ${admin_name}!`,
          '',
          `Vaš klub "${club_name}" je uspješno kreiran.`,
          'Potvrdite e-mail adresu klikom na link ispod:',
          '',
          verifyLink,
          '',
          'Link je valjan 24 sata.',
          'Ako niste kreirali ovaj račun, možete ignorisati ovaj e-mail.',
          '',
          '© 2026 Klavio',
        ].join('\n'),
        html: await verifyEmailHtml(admin_name, club_name, verifyLink),
      });
    } catch (mailErr) {
      console.error('Mail send error:', mailErr.message);
    }

    // Notify the Klavio team of the new signup (non-blocking, never fails the request)
    sendMail({
      to: process.env.MAIL_USER || 'info@klavioclub.com',
      subject: `Novi klub registrovan - ${club_name}`,
      text: `Novi klub: ${club_name}\nGrad: ${club_city || '-'}\nAdministrator: ${admin_name}\nE-mail: ${email}`,
      html: newClubNotificationHtml(club_name, club_city, admin_name, email),
    }).catch(err => console.error('Admin notify mail error:', err.message));

    res.status(201).json({
      message: 'Klub kreiran! Provjerite vaš e-mail inbox za link potvrde.',
      email,
    });
  } catch (err) {
    await conn.rollback();
    if (err.code === 'ER_DUP_ENTRY') return res.status(400).json({ message: 'Email već postoji' });
    res.status(500).json({ message: 'Server error' });
  } finally {
    conn.release();
  }
};

exports.verifyEmail = async (req, res) => {
  const { token } = req.query;
  if (!token) return res.redirect('/app/verify-email.html?error=invalid');
  try {
    const [rows] = await db.query(
      "SELECT id, name, email, club_id FROM users WHERE verification_token = ? AND verification_expires > NOW() AND email_verified = 0 AND token_purpose = 'verify'",
      [token]
    );
    if (!rows.length) return res.redirect('/app/verify-email.html?error=expired');
    const user = rows[0];
    await db.query(
      'UPDATE users SET email_verified = 1, verification_token = NULL, verification_expires = NULL, token_purpose = NULL WHERE id = ?',
      [user.id]
    );

    // Welcome email - non-blocking, doesn't delay the redirect
    (async () => {
      let clubName = 'Klavio';
      if (user.club_id) {
        const [clubRows] = await db.query('SELECT name FROM clubs WHERE id = ?', [user.club_id]);
        clubName = clubRows[0]?.name || clubName;
      }
      try {
        const html = await welcomeEmailHtml(user.name, clubName);
        if (html) {
          await sendMail({
            to: user.email,
            subject: `Dobrodošli u ${clubName} - vaš nalog je aktivan`,
            text: `Dobrodošli u Klavio, ${user.name}!\n\nVaš nalog je aktiviran i klub "${clubName}" je spreman za upravljanje.\n\nOtvorite Klavio: ${process.env.APP_URL || 'http://localhost:3000'}/app/\n\n© 2026 Klavio`,
            html,
          });
        }
      } catch (mailErr) {
        console.error('Welcome mail error:', mailErr.message);
      }
    })();

    res.redirect('/app/verify-email.html?success=1');
  } catch (err) {
    res.redirect('/app/verify-email.html?error=server');
  }
};

exports.createUser = async (req, res) => {
  const { name, email, role } = req.body;
  const club_id = req.user.role === 'super_admin' ? (req.body.club_id || null) : req.user.club_id;
  if (!name || !email || !role)
    return res.status(400).json({ message: 'Popunite sva obavezna polja' });
  // A club admin may only grant roles within their own club (admin/coach/member) -
  // never super_admin, which would hand out platform-wide access.
  const allowedRoles = req.user.role === 'super_admin'
    ? ['super_admin', 'admin', 'coach', 'member']
    : ['admin', 'coach', 'member'];
  if (!allowedRoles.includes(role))
    return res.status(403).json({ message: 'Nemate ovlaštenje da dodijelite tu ulogu' });
  try {
    const placeholder = crypto.randomBytes(32).toString('hex');
    const password_hash = await bcrypt.hash(placeholder, 10);
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    const [result] = await db.query(
      "INSERT INTO users (name, email, password_hash, role, club_id, email_verified, verification_token, verification_expires, token_purpose) VALUES (?, ?, ?, ?, ?, 0, ?, ?, 'invite')",
      [name, email, password_hash, role, club_id, token, expires]
    );

    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const setPasswordLink = `${appUrl}/app/set-password.html?token=${token}`;

    let clubName = 'Klavio';
    if (club_id) {
      const [clubRows] = await db.query('SELECT name FROM clubs WHERE id = ?', [club_id]);
      clubName = clubRows[0]?.name || 'Klavio';
    }

    try {
      await sendMail({
        to: email,
        subject: `Dobrodošli u ${clubName} - Postavite vašu lozinku`,
        text: [
          `Pozdrav ${name},`,
          '',
          `Administrator kluba "${clubName}" je kreirao vaš nalog na Klavio platformi.`,
          '',
          'Kliknite na link ispod da postavite lozinku i aktivirate nalog:',
          '',
          setPasswordLink,
          '',
          'Link je valjan 7 dana.',
          'Ako niste očekivali ovaj e-mail, možete ga ignorisati.',
          '',
          '© 2026 Klavio',
        ].join('\n'),
        html: await inviteEmailHtml(name, role, clubName, setPasswordLink),
      });
    } catch (mailErr) {
      console.error('Welcome mail error:', mailErr.message);
    }

    res.status(201).json({ id: result.insertId, name, email, role, club_id });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') return res.status(400).json({ message: 'Email već postoji' });
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getProfile = async (req, res) => {
  try {
    const [rows] = await db.query(
      'SELECT id, name, email, role, club_id, phone, avatar_url, created_at FROM users WHERE id = ?',
      [req.user.id]
    );
    if (!rows.length) return res.status(404).json({ message: 'Korisnik nije pronađen' });
    const user = rows[0];
    if (user.club_id) {
      const [clubRows] = await db.query('SELECT name FROM clubs WHERE id = ?', [user.club_id]);
      user.club_name = clubRows[0]?.name || null;
    }
    res.json(user);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.updateProfile = async (req, res) => {
  const { name, phone, email } = req.body;
  try {
    if (!name || !name.trim()) return res.status(400).json({ message: 'Ime je obavezno' });
    if (email && email !== req.user.email) {
      const [exists] = await db.query('SELECT id FROM users WHERE email = ? AND id != ?', [email, req.user.id]);
      if (exists.length) return res.status(400).json({ message: 'Email već koristi drugi korisnik' });
    }
    await db.query(
      'UPDATE users SET name = ?, phone = ?, email = COALESCE(?, email) WHERE id = ?',
      [name.trim(), phone || null, email || null, req.user.id]
    );
    const [rows] = await db.query(
      'SELECT id, name, email, role, club_id, phone, avatar_url FROM users WHERE id = ?',
      [req.user.id]
    );
    res.json({ message: 'Profil ažuriran', user: rows[0] });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.uploadAvatar = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'Nema fajla' });
    const type = detectImageType(req.file.buffer);
    if (!type) return res.status(400).json({ message: 'Fajl nije validna slika' });
    const [[prev]] = await db.query('SELECT avatar_url FROM users WHERE id = ?', [req.user.id]);
    const avatarUrl = await uploadToR2(`avatars/user_${req.user.id}_${Date.now()}${type.ext}`, req.file.buffer, type.mime);
    await db.query('UPDATE users SET avatar_url = ? WHERE id = ?', [avatarUrl, req.user.id]);
    if (prev?.avatar_url) {
      const oldKey = keyFromUrl(prev.avatar_url);
      if (oldKey) deleteFromR2(oldKey).catch(err => console.error('R2 delete error:', err.message));
    }
    res.json({ message: 'Avatar ažuriran', avatar_url: avatarUrl });
  } catch (err) {
    console.error('Avatar upload error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
};

exports.changePassword = async (req, res) => {
  const { currentPassword, newPassword } = req.body;
  try {
    const [rows] = await db.query('SELECT password_hash FROM users WHERE id = ?', [req.user.id]);
    const valid = await bcrypt.compare(currentPassword, rows[0].password_hash);
    if (!valid) return res.status(400).json({ message: 'Trenutna lozinka nije ispravna' });
    const hash = await bcrypt.hash(newPassword, 10);
    await db.query('UPDATE users SET password_hash = ? WHERE id = ?', [hash, req.user.id]);
    res.json({ message: 'Lozinka uspješno promijenjena' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.forgotPassword = async (req, res) => {
  const { email } = req.body;
  try {
    const successMsg = { message: 'Ako nalog postoji, poslan je e-mail za resetovanje lozinke.' };
    if (!email) return res.json(successMsg);
    const [rows] = await db.query('SELECT id, name FROM users WHERE email = ? AND is_active = 1', [email]);
    if (!rows.length) return res.json(successMsg);
    const user = rows[0];
    const token = crypto.randomBytes(32).toString('hex');
    const expires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour
    await db.query("UPDATE users SET verification_token = ?, verification_expires = ?, token_purpose = 'reset' WHERE id = ?", [token, expires, user.id]);
    const appUrl = process.env.APP_URL || 'http://localhost:3000';
    const resetLink = `${appUrl}/app/reset-password.html?token=${token}`;
    resetPasswordEmailHtml(user.name, resetLink).then(html => sendMail({
      to: email,
      subject: 'Resetovanje lozinke – Klavio',
      text: `Pozdrav ${user.name},\n\nZatraženo je resetovanje lozinke za vaš Klavio nalog.\n\nKliknite na link ispod:\n\n${resetLink}\n\nLink važi 1 sat. Ako niste zatražili resetovanje lozinke, ignorišite ovaj e-mail.\n\n© 2026 Klavio`,
      html
    })).catch(e => console.error('Reset mail error:', e.message));
    res.json(successMsg);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.validateResetToken = async (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).json({ message: 'Token nije naveden' });
  try {
    const [rows] = await db.query(
      "SELECT name, email FROM users WHERE verification_token = ? AND verification_expires > NOW() AND token_purpose = 'reset'",
      [token]
    );
    if (!rows.length) return res.status(404).json({ message: 'Link nije validan ili je istekao' });
    res.json({ name: rows[0].name, email: rows[0].email });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.resetPassword = async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ message: 'Token i lozinka su obavezni' });
  if (password.length < 8) return res.status(400).json({ message: 'Lozinka mora imati najmanje 8 karaktera' });
  try {
    const [rows] = await db.query(
      "SELECT id FROM users WHERE verification_token = ? AND verification_expires > NOW() AND token_purpose = 'reset'",
      [token]
    );
    if (!rows.length) return res.status(400).json({ message: 'Link nije validan ili je istekao' });
    const hash = await bcrypt.hash(password, 10);
    await db.query(
      'UPDATE users SET password_hash = ?, email_verified = 1, verification_token = NULL, verification_expires = NULL, token_purpose = NULL WHERE id = ?',
      [hash, rows[0].id]
    );
    res.json({ message: 'Lozinka je uspješno resetovana. Možete se prijaviti.' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.updateClubBranding = async (req, res) => {
  const { name, primary_color, secondary_color } = req.body;
  const clubId = req.user.club_id;
  if (!clubId) return res.status(403).json({ message: 'Nema kluba' });
  try {
    await db.query(
      'UPDATE clubs SET name=COALESCE(?,name), primary_color=COALESCE(?,primary_color), secondary_color=COALESCE(?,secondary_color) WHERE id=?',
      [name || null, primary_color || null, secondary_color || null, clubId]
    );
    const [rows] = await db.query('SELECT * FROM clubs WHERE id = ?', [clubId]);
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.validateSetPasswordToken = async (req, res) => {
  const { token } = req.query;
  if (!token) return res.status(400).json({ message: 'Token nije naveden' });
  try {
    const [rows] = await db.query(
      "SELECT name, email FROM users WHERE verification_token = ? AND verification_expires > NOW() AND email_verified = 0 AND token_purpose = 'invite'",
      [token]
    );
    if (!rows.length) return res.status(404).json({ message: 'Link nije validan ili je istekao' });
    res.json({ name: rows[0].name, email: rows[0].email });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.setPassword = async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ message: 'Token i lozinka su obavezni' });
  if (password.length < 8) return res.status(400).json({ message: 'Lozinka mora imati najmanje 8 karaktera' });
  try {
    const [rows] = await db.query(
      "SELECT id FROM users WHERE verification_token = ? AND verification_expires > NOW() AND email_verified = 0 AND token_purpose = 'invite'",
      [token]
    );
    if (!rows.length) return res.status(400).json({ message: 'Link nije validan ili je istekao' });
    const hash = await bcrypt.hash(password, 10);
    await db.query(
      'UPDATE users SET password_hash = ?, email_verified = 1, verification_token = NULL, verification_expires = NULL, token_purpose = NULL WHERE id = ?',
      [hash, rows[0].id]
    );
    res.json({ message: 'Lozinka je uspješno postavljena. Možete se prijaviti.' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};
