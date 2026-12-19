

-- Option A: Keep teams & PINs, reset balances to starting_balance, sign out phones, back to Q1
SELECT public.reset_game_session('d84a1f88-93db-4a91-ac0a-9098c7bd7845'::uuid, FALSE);

-- Option B: Delete all teams too, back to Q1 (Teams (0))
SELECT public.reset_game_session('d84a1f88-93db-4a91-ac0a-9098c7bd7845'::uuid, TRUE);