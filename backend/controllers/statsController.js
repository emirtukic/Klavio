const db = require('../config/db');
const { assertClubOwned } = require('../utils/clubScope');

// A coach/member in more than one selection can filter stats to one at a
// time (like admins already could), picking from only the selections they
// belong to; defaults to their primary selection if none is picked.
function resolveSelId(req) {
  if (req.user.role === 'coach' || req.user.role === 'member') {
    const ids = req.user.selection_ids || [];
    const picked = req.query.selection_id ? Number(req.query.selection_id) : null;
    if (picked && ids.includes(picked)) return picked;
    return req.user.selection_id || ids[0] || null;
  }
  return req.query.selection_id || null;
}

exports.getPlayerStats = async (req, res) => {
  try {
    const memberId = req.params.memberId;
    const [rows] = await db.query(`
      SELECT ps.*, m.match_date, m.opponent, m.result, m.goals_for, m.goals_against
      FROM player_stats ps JOIN matches m ON ps.match_id = m.id
      WHERE ps.member_id = ? AND ps.club_id = ? AND m.result != 'pending'
      ORDER BY m.match_date DESC
    `, [memberId, req.user.club_id]);
    // Conceded/clean-sheet only make sense for a goalkeeper, but they're
    // cheap to compute for anyone from data we already have (no separate
    // GK-only input needed). Gated on `started` rather than minutes_played>0 -
    // if a match had two keepers (one starting, one subbed in), crediting
    // both with the match's full goals_against would double-count it.
    // `conceded_override` lets a coach manually set this per player per
    // match (e.g. there was a keeper change) when the auto split isn't right.
    const totals = rows.reduce((acc, r) => {
      const hasOverride = r.conceded_override !== null && r.conceded_override !== undefined;
      const conceded = hasOverride ? r.conceded_override : (r.started ? (r.goals_against || 0) : 0);
      const cleanSheet = hasOverride ? conceded === 0 : !!(r.started && r.goals_against === 0);
      return {
        goals: acc.goals + r.goals,
        assists: acc.assists + r.assists,
        yellow_cards: acc.yellow_cards + r.yellow_cards,
        red_cards: acc.red_cards + r.red_cards,
        minutes_played: acc.minutes_played + r.minutes_played,
        matches: acc.matches + 1,
        conceded: acc.conceded + conceded,
        clean_sheets: acc.clean_sheets + (cleanSheet ? 1 : 0),
      };
    }, { goals: 0, assists: 0, yellow_cards: 0, red_cards: 0, minutes_played: 0, matches: 0, conceded: 0, clean_sheets: 0 });
    res.json({ stats: rows, totals });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getMemberTrainingAttendance = async (req, res) => {
  try {
    const memberId = req.params.memberId;
    const [[member]] = await db.query('SELECT id FROM members WHERE id=? AND club_id=?', [memberId, req.user.club_id]);
    if (!member) return res.status(404).json({ message: 'Član nije pronađen' });
    const [selRows] = await db.query('SELECT selection_id FROM member_selections WHERE member_id=?', [memberId]);
    const selIds = selRows.map(r => r.selection_id);
    const selClause = selIds.length ? ' AND (ts.selection_id IN (?) OR ts.selection_id IS NULL)' : ' AND ts.selection_id IS NULL';
    const params = [memberId, req.user.club_id];
    if (selIds.length) params.push(selIds);
    // Only sessions that have already happened count - an upcoming session
    // with no attendance taken yet isn't a "missed" training.
    const [sessions] = await db.query(`
      SELECT ts.id, ts.title, ts.session_date, ta.status
      FROM training_sessions ts
      LEFT JOIN training_attendance ta ON ta.session_id = ts.id AND ta.member_id = ?
      WHERE ts.club_id = ? AND ts.status != 'cancelled' AND ts.session_date <= NOW()${selClause}
      ORDER BY ts.session_date DESC
    `, params);
    const marked = sessions.filter(s => s.status);
    const present = marked.filter(s => s.status === 'present').length;
    res.json({ sessions, pct: marked.length ? Math.round(present / marked.length * 100) : null });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getMemberMatchAttendance = async (req, res) => {
  try {
    const memberId = req.params.memberId;
    const [[member]] = await db.query('SELECT id FROM members WHERE id=? AND club_id=?', [memberId, req.user.club_id]);
    if (!member) return res.status(404).json({ message: 'Član nije pronađen' });
    const [selRows] = await db.query('SELECT selection_id FROM member_selections WHERE member_id=?', [memberId]);
    const selIds = selRows.map(r => r.selection_id);
    const selClause = selIds.length ? ' AND (m.selection_id IN (?) OR m.selection_id IS NULL)' : ' AND m.selection_id IS NULL';
    const params = [memberId, req.user.club_id];
    if (selIds.length) params.push(selIds);
    const [matches] = await db.query(`
      SELECT m.id, m.opponent, m.match_date, m.result, ps.started, ps.minutes_played
      FROM matches m
      LEFT JOIN player_stats ps ON ps.match_id = m.id AND ps.member_id = ?
      WHERE m.club_id = ? AND m.result != 'pending'${selClause}
      ORDER BY m.match_date DESC
    `, params);
    const played = matches.filter(m => m.started || (m.minutes_played || 0) > 0).length;
    res.json({ matches, pct: matches.length ? Math.round(played / matches.length * 100) : null });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getClubStats = async (req, res) => {
  try {
    const selId = resolveSelId(req);

    if (req.user.role === 'coach' && !selId) {
      return res.json({ topScorers: [], attendance: [], matchResults: [] });
    }
    // EXISTS against the join table (not m.selection_id) so a member who
    // belongs to this selection as an additional (non-primary) one is still
    // counted - one placeholder, so param-array positions stay unchanged.
    const mSel = selId ? ' AND EXISTS (SELECT 1 FROM member_selections ms2 WHERE ms2.member_id=m.id AND ms2.selection_id=?)' : '';
    const sSel = selId ? ' AND selection_id = ?' : '';

    const scorerParams = [req.user.club_id];
    if (selId) scorerParams.push(selId);
    const [topScorers] = await db.query(`
      SELECT u.name, m.id as member_id, SUM(ps.goals) as goals, SUM(ps.assists) as assists,
             SUM(ps.yellow_cards) as yellow_cards, SUM(ps.red_cards) as red_cards,
             SUM(ps.minutes_played) as minutes_played, COUNT(*) as matches,
             s.name AS selection_name
      FROM player_stats ps
      JOIN members m ON ps.member_id = m.id
      JOIN users u ON m.user_id = u.id
      LEFT JOIN selections s ON m.selection_id = s.id
      WHERE ps.club_id = ?${mSel}
      GROUP BY ps.member_id, s.name
      ORDER BY goals DESC LIMIT 10
    `, scorerParams);

    const attParams = [req.user.club_id];
    if (selId) attParams.push(selId);
    attParams.push(req.user.club_id);
    if (selId) attParams.push(selId);
    attParams.push(req.user.club_id);
    if (selId) attParams.push(selId);
    const [attendance] = await db.query(`
      SELECT u.name, m.id as member_id,
        COUNT(ta.id) as present_count,
        (SELECT COUNT(*) FROM training_sessions WHERE club_id = ?${sSel} AND status != 'cancelled') as total_sessions
      FROM members m
      JOIN users u ON m.user_id = u.id
      LEFT JOIN training_attendance ta ON ta.member_id = m.id AND ta.status = 'present'
        AND ta.session_id IN (SELECT id FROM training_sessions WHERE club_id = ?${sSel})
      WHERE m.club_id = ?${mSel}
      GROUP BY m.id ORDER BY present_count DESC
    `, attParams);

    const matchParams = [req.user.club_id];
    if (selId) matchParams.push(selId);
    const [matchResults] = await db.query(`
      SELECT result, COUNT(*) as count FROM matches WHERE club_id = ?${sSel} AND result != 'pending' GROUP BY result
    `, matchParams);

    res.json({ topScorers, attendance, matchResults });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.upsertStats = async (req, res) => {
  const { member_id, goals, assists, yellow_cards, red_cards, minutes_played, started, conceded_override } = req.body;
  const match_id = req.params.matchId;
  try {
    if (!(await assertClubOwned('matches', match_id, req.user.club_id))) return res.status(404).json({ message: 'Utakmica nije pronađena' });
    if (!(await assertClubOwned('members', member_id, req.user.club_id))) return res.status(404).json({ message: 'Član nije pronađen' });
    const minutes = Math.min(Math.max(parseInt(minutes_played) || 90, 0), 90);
    const override = (conceded_override === '' || conceded_override === null || conceded_override === undefined)
      ? null : Math.max(parseInt(conceded_override) || 0, 0);
    await db.query(`
      INSERT INTO player_stats (member_id, match_id, club_id, goals, assists, yellow_cards, red_cards, minutes_played, started, conceded_override)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON DUPLICATE KEY UPDATE goals=VALUES(goals), assists=VALUES(assists), yellow_cards=VALUES(yellow_cards),
        red_cards=VALUES(red_cards), minutes_played=VALUES(minutes_played), started=VALUES(started), conceded_override=VALUES(conceded_override)
    `, [member_id, match_id, req.user.club_id, goals||0, assists||0, yellow_cards||0, red_cards||0, minutes, started??true, override]);
    res.json({ message: 'Statistika ažurirana' });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getMatchStats = async (req, res) => {
  try {
    const [rows] = await db.query(`
      SELECT ps.*, u.name, m.membership_number, m.jersey_number, m.position
      FROM player_stats ps
      JOIN members m ON ps.member_id = m.id
      JOIN users u ON m.user_id = u.id
      WHERE ps.match_id = ? AND ps.club_id = ?
    `, [req.params.matchId, req.user.club_id]);
    res.json(rows);
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getOverview = async (req, res) => {
  try {
    const selId = resolveSelId(req);

    if (req.user.role === 'coach' && !selId) {
      return res.json({ matches_played: 0, goals_for: 0, goals_against: 0, wins: 0, draws: 0, losses: 0, win_pct: 0, training_sessions: 0, avg_attendance_pct: 0 });
    }
    const sel = selId ? ' AND selection_id = ?' : '';
    const p = [req.user.club_id];
    if (selId) p.push(selId);

    const [[matches]] = await db.query(
      `SELECT COUNT(*) AS played,
        COALESCE(SUM(goals_for),0) AS goals_for,
        COALESCE(SUM(goals_against),0) AS goals_against,
        COUNT(CASE WHEN result='win'  THEN 1 END) AS wins,
        COUNT(CASE WHEN result='draw' THEN 1 END) AS draws,
        COUNT(CASE WHEN result='loss' THEN 1 END) AS losses
       FROM matches WHERE club_id=?${sel} AND result != 'pending'`, p);

    const [[att]] = await db.query(
      `SELECT COUNT(DISTINCT ts.id) AS sessions,
        COUNT(CASE WHEN ta.status='present' THEN 1 END) AS present_count,
        COUNT(ta.id) AS total_records
       FROM training_sessions ts
       LEFT JOIN training_attendance ta ON ta.session_id = ts.id
       WHERE ts.club_id=?${sel}`, p);

    const played = parseInt(matches.played || 0);
    const wins   = parseInt(matches.wins   || 0);
    const pr     = parseInt(att.present_count || 0);
    const tr     = parseInt(att.total_records || 0);
    res.json({
      matches_played:     played,
      goals_for:          parseInt(matches.goals_for || 0),
      goals_against:      parseInt(matches.goals_against || 0),
      wins,
      draws:              parseInt(matches.draws || 0),
      losses:             parseInt(matches.losses || 0),
      win_pct:            played > 0 ? Math.round(wins / played * 100) : 0,
      training_sessions:  parseInt(att.sessions || 0),
      avg_attendance_pct: tr > 0 ? Math.round(pr / tr * 100) : 0
    });
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};

exports.getAttendanceStats = async (req, res) => {
  try {
    const selId = resolveSelId(req);

    if (req.user.role === 'coach' && !selId) {
      return res.json([]);
    }
    // params order: [subquery: club_id, (selId)], [outer: club_id, (selId)]
    const params = [req.user.club_id];
    if (selId) params.push(selId);
    params.push(req.user.club_id);
    if (selId) params.push(selId);
    const [rows] = await db.query(`
      SELECT m.id, u.name,
        SUM(CASE WHEN ta.status='present' THEN 1 ELSE 0 END) as present,
        SUM(CASE WHEN ta.status='absent' THEN 1 ELSE 0 END) as absent,
        SUM(CASE WHEN ta.status='excused' THEN 1 ELSE 0 END) as excused,
        COUNT(ta.id) as total,
        s.name AS selection_name
      FROM members m
      JOIN users u ON m.user_id = u.id
      LEFT JOIN training_attendance ta ON ta.member_id = m.id
        AND ta.session_id IN (SELECT id FROM training_sessions WHERE club_id = ?${selId ? ' AND selection_id = ?' : ''})
      LEFT JOIN selections s ON m.selection_id = s.id
      WHERE m.club_id = ?${selId ? ' AND EXISTS (SELECT 1 FROM member_selections ms2 WHERE ms2.member_id=m.id AND ms2.selection_id=?)' : ''}
      GROUP BY m.id, s.name ORDER BY u.name
    `, params);
    res.json(rows);
  } catch (err) { res.status(500).json({ message: 'Server error' }); }
};
