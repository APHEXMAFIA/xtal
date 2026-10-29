-- Deeper pools (user decision 2026-10-28, replaces D1's 275-400 XT clamp).
--
-- At 275 XT per pool one 8 XT buy moved a price about 6%, and the largest allowed trade about 10%. At 1,500 XT
-- the same 8 XT buy moves it about 1%, and a player's whole 50 XT balance about 7%. Engine moves are percentages
-- of the pool, so they are unchanged.
--
-- Only the seed for the NEXT season changes: open_season reads POOL_SEED_CASH when it creates pools. Pools of a
-- season that is already open keep their seed (the closed-economy check compares pools against their seed rows).
update public.config set value = 150000, updated_at = now() where key = 'POOL_SEED_CASH';
