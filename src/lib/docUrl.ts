import { supabase } from './supabase'
import { publishWarnings } from './serverWarnings'

/**
 * A short-lived link to a stored document — or null, SAID.
 *
 * Seven screens asked Storage for a signed URL and ignored the error, so
 * "view document" on a file that could not be reached did nothing at all. Same
 * shape as the old `data` (`{ signedUrl }`), so callers change one line; a
 * failure now also tells her (ServerWarnings) instead of staying silent.
 */
export async function signedDocUrl(path: string, ttlSeconds = 3600): Promise<{ signedUrl: string } | null> {
  const { data, error } = await supabase.storage.from('documents').createSignedUrl(path, ttlSeconds)
  if (error || !data?.signedUrl) {
    console.warn('[docUrl] signed URL failed:', path, error?.message)
    publishWarnings(['הקובץ לא נפתח — ייתכן שהוא לא נשמר באחסון או שאין גישה אליו. אפשר לפתוח את המייל המקורי.'])
    return null
  }
  return { signedUrl: data.signedUrl }
}
