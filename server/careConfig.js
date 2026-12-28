// This is the entire public configuration contract. Never spread server env.
export function publicCareConfig(env) {
  const { SUPABASE_URL: url, SUPABASE_ANON_KEY: publishableKey } = env;
  if (!/^https:\/\/[a-z0-9]+\.supabase\.co$/.test(url || '') || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey || '')) {
    return { configured: false };
  }
  const config = { configured: true, url, publishableKey, journalV2: env.NEPHOLIO_JOURNAL_V2 === 'true' };
  if (env.NEPHOLIO_JOURNAL_V2 === 'read') config.journalRead = true;
  try {
    const app = new URL(env.APP_PUBLIC_URL);
    if (app.protocol === 'https:' && app.href === app.origin + '/') config.appOrigin = app.origin;
  } catch { /* Use the current web origin. */ }
  return config;
}
