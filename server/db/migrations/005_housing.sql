-- Woning en hypotheek: accounts marked is_housing = 1 (a house valued at its WOZ value, the mortgage parts, a
-- bouwdepot) can be left out of net worth together with one switch (setting includeHousing, see
-- server/ledger/settings.ts). Marking is per account, so it does not depend on names or types; mortgage parts
-- that are clearly named as such are marked here once, the house itself has to be marked by hand.

ALTER TABLE accounts ADD COLUMN is_housing INTEGER NOT NULL DEFAULT 0 CHECK (is_housing IN (0, 1));

UPDATE accounts SET is_housing = 1 WHERE type = 'loan' AND name LIKE 'Hypotheek%';
