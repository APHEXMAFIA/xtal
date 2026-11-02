import { secretClient } from './supabase';
import { sitePaused } from '../site-pause';
export async function readSitePause(): Promise<boolean> {
  try {
    const { data, error } = await secretClient().rpc('server_site_paused').abortSignal(AbortSignal.timeout(5000));
    return sitePaused(data, error);
  } catch { return true; }
}
