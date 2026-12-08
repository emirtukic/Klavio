const db = require('../config/db');

// A coach may only view/edit the lineup of a match in one of their own
// selections - unlike other roles here, club_id alone isn't enough scope.
async function matchInCoachScope(req, matchId) {
  if (req.user.role !== 'coach') return true;
  const ids = req.user.selection_ids || [];
  if (!ids.length) return false;
  const [[match]] = await db.query('SELECT selection_id FROM matches WHERE id=? AND club_id=?', [matchId, req.user.club_id]);
  return !!match && ids.includes(match.selection_id);
}

exports.getLineup = async (req, res) => {
  try {
    if (!(await matchInCoachScope(req, req.params.matchId))) return res.status(404).json({ message: 'Utakmica nije pronađena' });
    const [rows] = await db.query(`
      SELECT ml.*, u.name, m.jersey_number as default_jersey, m.position as default_position, m.status
      FROM match_lineup ml
      JOIN members m ON ml.member_id = m.id
      JOIN users u ON m.user_id = u.id
      WHERE ml.match_id = ? AND ml.club_id = ?
      ORDER BY ml.is_starter DESC, ml.position
    `, [req.params.matchId, req.user.club_id]);
    const [[matchRow]] = await db.query(
      'SELECT formation FROM matches WHERE id = ? AND club_id = ?',
      [req.params.matchId, req.user.club_id]
    );
    res.json({ players: rows, formation: matchRow?.formation || null });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.saveLineup = async (req, res) => {
  const { players, formation } = req.body;
  const match_id = req.params.matchId;
  if (!Array.isArray(players)) return res.status(400).json({ message: 'players mora biti niz' });
  if (!(await matchInCoachScope(req, match_id))) return res.status(404).json({ message: 'Utakmica nije pronađena' });
  const conn = await db.getConnection();
  try {
    await conn.beginTransaction();
    await conn.query('DELETE FROM match_lineup WHERE match_id=? AND club_id=?', [match_id, req.user.club_id]);
    for (const p of players) {
      await conn.query(
        'INSERT INTO match_lineup (match_id, member_id, club_id, position, is_starter, jersey_number) VALUES (?,?,?,?,?,?)',
        [match_id, p.member_id, req.user.club_id, p.position||null, p.is_starter??true, p.jersey_number||null]
      );
    }
    if (formation) {
      await conn.query('UPDATE matches SET formation=? WHERE id=? AND club_id=?',
        [formation, match_id, req.user.club_id]);
    }
    await conn.commit();
    res.json({ message: 'Postava sačuvana' });
  } catch (err) {
    await conn.rollback();
    res.status(500).json({ message: 'Server error' });
  } finally { conn.release(); }
};

exports.removePlayer = async (req, res) => {
  try {
    if (!(await matchInCoachScope(req, req.params.matchId))) return res.status(404).json({ message: 'Utakmica nije pronađena' });
    await db.query('DELETE FROM match_lineup WHERE match_id=? AND member_id=? AND club_id=?',
      [req.params.matchId, req.params.memberId, req.user.club_id]);
    res.json({ message: 'Igrač uklonjen iz postave' });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};
