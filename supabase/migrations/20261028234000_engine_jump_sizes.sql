-- More meaningful jumps (user decision 2026-10-28): the 30-second step stays; the jumps get bigger and a little
-- more frequent. Settings only; no engine code changes. Hard limits stay in the table's CHECK constraints
-- (max_jump_bps 400 = 4%, band 30%), and the engine still pulls prices back from the edges of the band.
--
--   active hours: P(jump) 25% -> 30% per ticker per step
--   tiers [weight, min bps, max bps]: before [[60,15,40],[28,40,100],[10,100,200],[2,200,350]]
--   expected size of a jump: about 0.57% -> about 1.2%; a 2.5-4% move is about 1 in 12 jumps
--
-- After-hours settings (quiet overnight market) are unchanged.
update xtal_private.engine_config
   set p_jump_bps = 3000,
       tiers = '[[40,20,60],[32,60,150],[20,150,250],[8,250,400]]'::jsonb,
       updated_at = now();
