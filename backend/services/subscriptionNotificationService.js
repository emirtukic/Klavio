const db = require('../config/db');
const { createNotification } = require('../controllers/notificationController');
const { send: sendMail } = require('../config/mailer');
const { renderEmail } = require('../config/emailTemplateStore');

const MAIL_ENABLED = !!(process.env.MAIL_USER && process.env.BREVO_API_KEY);
const APP_URL = process.env.APP_URL || 'http://localhost:3000';

// Notifies every admin of each given club that its subscription just lapsed
// into 'overdue' - called right after the nightly cron flips the status, so
// the transition doesn't pass silently.
async function notifyOverdueSubscriptions(clubIds) {
  if (!clubIds.length) return;
  const [clubs] = await db.query(
    `SELECT c.id, c.name, cs.current_period_end
     FROM clubs c JOIN club_subscriptions cs ON cs.club_id = c.id
     WHERE c.id IN (?)`, [clubIds]
  );
  for (const club of clubs) {
    const [admins] = await db.query(
      `SELECT id, name, email FROM users WHERE club_id = ? AND role = 'admin' AND is_active = TRUE`,
      [club.id]
    );
    const dateStr = club.current_period_end ? new Date(club.current_period_end).toLocaleDateString('bs-BA') : '-';
    for (const admin of admins) {
      await createNotification(
        admin.id, club.id,
        'Pretplata je istekla',
        `Pretplata kluba ${club.name} je istekla (${dateStr}) i status je promijenjen u "zakašnjelo".`,
        'danger',
        '/pages/my-subscription/index.html'
      ).catch(() => {});

      if (!MAIL_ENABLED || !admin.email) continue;
      try {
        const r = await renderEmail('subscription_overdue',
          { ime: admin.name, klub: club.name, datum: dateStr, __link: `${APP_URL}/pages/my-subscription/index.html` },
          [['Klub', club.name], ['Datum isteka', dateStr]]
        );
        if (r.enabled) await sendMail({ to: admin.email, subject: r.subject, html: r.html });
      } catch (err) {
        console.error('[mail] subscription_overdue failed:', err.message);
      }
    }
  }
}

module.exports = { notifyOverdueSubscriptions };
