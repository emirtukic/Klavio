const db = require('../config/db');
const { notifyMatchCreated } = require('../services/matchNotificationService');

function selScope(req) {
  if (req.user.role === 'coach' || req.user.role === 'member') {
    // Restrict to every selection this person belongs to (primary + any
    // additional ones); only truly show nothing if they have none at all.
    const ids = req.user.selection_ids || [];
    if (ids.length)
      return { clause: ' AND selection_id IN (?)', param: ids };
    return { clause: ' AND 1=0', param: null };
  }
  // Admins may optionally filter by selection via query param
  const selId = req.query.selection_id || null;
  return selId ? { clause: ' AND selection_id = ?', param: selId } : { clause: '', param: null };
}

exports.getAll = async (req, res) => {
  try {
    const sel = selScope(req);
    const params = [req.user.club_id];
    if (sel.param) params.push(sel.param);
    const [rows] = await db.query(
      `SELECT m.*, s.name AS selection_name,
        (SELECT COUNT(*) FROM member_availability ma WHERE ma.event_type='match' AND ma.event_id=m.id AND ma.status='yes') as rsvp_yes_count
       FROM matches m
       LEFT JOIN selections s ON m.selection_id = s.id
       WHERE m.club_id = ?${sel.clause}
       ORDER BY m.match_date DESC`,
      params
    );
    res.json(rows);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getOne = async (req, res) => {
  try {
    const sel = selScope(req);
    const params = [req.params.id, req.user.club_id];
    if (sel.param) params.push(sel.param);
    const [rows] = await db.query(`SELECT * FROM matches WHERE id = ? AND club_id = ?${sel.clause}`, params);
    if (!rows.length) return res.status(404).json({ message: 'Utakmica nije pronađena' });
    res.json(rows[0]);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.create = async (req, res) => {
  const { opponent, location, match_date, match_type, home_away, notes, selection_id } = req.body;
  // A coach picks which of their own selections this match is for (defaults
  // to their primary one); admins choose freely from any club selection.
  let selId;
  if (req.user.role === 'coach') {
    const ids = req.user.selection_ids || [];
    selId = (selection_id && ids.includes(Number(selection_id))) ? Number(selection_id) : req.user.selection_id;
    if (!selId) return res.status(400).json({ message: 'Trener mora biti dodijeljen selekciji' });
  } else {
    selId = selection_id || null;
  }
  try {
    const [result] = await db.query(
      'INSERT INTO matches (opponent, location, match_date, match_type, home_away, notes, club_id, selection_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [opponent, location, match_date, match_type || 'league', home_away || 'home', notes, req.user.club_id, selId]
    );
    notifyMatchCreated(
      { opponent, location, match_date, match_type, home_away },
      req.user.club_id, selId, req.user.id
    ).catch(() => {});
    res.status(201).json({ id: result.insertId });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.update = async (req, res) => {
  const { opponent, location, match_date, match_type, home_away, result, goals_for, goals_against, notes } = req.body;
  const ids = req.user.selection_ids || [];
  // A coach with no selection assigned yet must match nothing, not everything -
  // an empty IN (?) clause would otherwise be omitted and leave them unrestricted.
  const coachClause = req.user.role === 'coach' ? (ids.length ? ' AND selection_id IN (?)' : ' AND 1=0') : '';
  const params = [opponent, location, match_date, match_type, home_away, result, goals_for, goals_against, notes, req.params.id, req.user.club_id];
  if (ids.length && req.user.role === 'coach') params.push(ids);
  try {
    // A result can't exist for a match that hasn't been played yet.
    if (result != null && result !== 'pending') {
      const [[existing]] = await db.query('SELECT match_date FROM matches WHERE id=? AND club_id=?', [req.params.id, req.user.club_id]);
      if (!existing) return res.status(404).json({ message: 'Utakmica nije pronađena' });
      const effectiveDate = new Date(match_date || existing.match_date);
      if (effectiveDate > new Date()) {
        return res.status(400).json({ message: 'Ne možete unijeti rezultat za utakmicu koja još nije odigrana' });
      }
    }
    await db.query(
      `UPDATE matches SET opponent=COALESCE(?,opponent), location=COALESCE(?,location), match_date=COALESCE(?,match_date), match_type=COALESCE(?,match_type), home_away=COALESCE(?,home_away), result=COALESCE(?,result), goals_for=COALESCE(?,goals_for), goals_against=COALESCE(?,goals_against), notes=COALESCE(?,notes) WHERE id=? AND club_id=?${coachClause}`,
      params
    );
    res.json({ message: 'Utakmica ažurirana' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.remove = async (req, res) => {
  const ids = req.user.selection_ids || [];
  const coachClause = req.user.role === 'coach' ? (ids.length ? ' AND selection_id IN (?)' : ' AND 1=0') : '';
  const params = [req.params.id, req.user.club_id];
  if (ids.length && req.user.role === 'coach') params.push(ids);
  try {
    await db.query(`DELETE FROM matches WHERE id = ? AND club_id = ?${coachClause}`, params);
    res.json({ message: 'Utakmica obrisana' });
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};

exports.getStandings = async (req, res) => {
  try {
    const type = ['league', 'cup', 'friendly'].includes(req.query.type) ? req.query.type : null;
    const typeClause = type ? ' AND m.match_type = ?' : '';
    const year = /^\d{4}$/.test(req.query.year) ? req.query.year : null;
    const yearClause = year ? ' AND YEAR(m.match_date) = ?' : '';
    const joinParams = [...(type ? [type] : []), ...(year ? [year] : [])];
    const [rows] = await db.query(`
      SELECT
        s.id, s.name, s.description,
        COUNT(CASE WHEN m.result IN ('win','draw','loss') THEN 1 END) as played,
        COUNT(CASE WHEN m.result = 'win'  THEN 1 END) as wins,
        COUNT(CASE WHEN m.result = 'draw' THEN 1 END) as draws,
        COUNT(CASE WHEN m.result = 'loss' THEN 1 END) as losses,
        COALESCE(SUM(CASE WHEN m.result IN ('win','draw','loss') THEN m.goals_for   ELSE 0 END), 0) as gf,
        COALESCE(SUM(CASE WHEN m.result IN ('win','draw','loss') THEN m.goals_against ELSE 0 END), 0) as ga
      FROM selections s
      LEFT JOIN matches m ON m.selection_id = s.id AND m.club_id = s.club_id${typeClause}${yearClause}
      WHERE s.club_id = ?
      GROUP BY s.id, s.name, s.description
    `, [...joinParams, req.user.club_id]);

    const table = rows.map(r => ({
      ...r,
      gd: Number(r.gf) - Number(r.ga),
      points: Number(r.wins) * 3 + Number(r.draws)
    })).sort((a, b) => b.points - a.points || b.gd - a.gd || b.gf - a.gf);

    res.json(table);
  } catch (err) {
    res.status(500).json({ message: 'Server error' });
  }
};
