import { secretClient } from './supabase';
import { sitePaused, siteStatus, type SiteStatus } from '../site-pause';
export async function readSitePause(): Promise<boolean> {
  try {
    const { data, error } = await secretClient().rpc('server_site_paused').abortSignal(AbortSignal.timeout(5000));
    return sitePaused(data, error);
  } catch { return true; }
}
// Pause and school-hours closure (20261104052054_school_hours). Fails closed.
export async function readSiteStatus(): Promise<SiteStatus> {
  try {
    const { data, error } = await secretClient().rpc('server_site_status').abortSignal(AbortSignal.timeout(5000));
    return siteStatus(data, error);
  } catch { return { paused: true, closed: false, reopensAt: null }; }
}
