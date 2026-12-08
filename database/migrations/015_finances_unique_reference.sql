-- Backs the "don't double-add income" check in autoAddIncome/autoAddTournamentIncome
-- with a real constraint - the previous check-then-insert (SELECT ... WHERE
-- reference=? then INSERT) had a race window a fast double-click could land in,
-- creating a duplicate finance entry for the same fee. MySQL unique indexes
-- allow multiple NULLs, so ordinary entries with no reference are unaffected.
ALTER TABLE finances ADD UNIQUE INDEX uniq_finances_club_reference (club_id, reference);
