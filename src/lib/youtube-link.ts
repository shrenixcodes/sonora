/** Reads the video out of YouTube and YouTube Music links. */

const HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "music.youtube.com", "www.youtube-nocookie.com"]);
const VIDEO_PATHS = new Set(["shorts", "live", "embed", "v"]);

/**
 * The video id in a link to a song or video, or null for anything else, such
 * as ordinary search words or a link to a playlist or channel. "https://" may
 * be missing, as it is when a link is copied from some address bars.
 */
export function videoIdFromLink(text: string): string | null {
  const trimmed = text.trim();
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  const [first, second] = url.pathname.split("/").filter(Boolean);
  let id: string | null | undefined;
  if (url.hostname === "youtu.be" || url.hostname === "www.youtu.be") id = first;
  else if (!HOSTS.has(url.hostname)) return null;
  else if (first === "watch") id = url.searchParams.get("v");
  else if (VIDEO_PATHS.has(first)) id = second;
  return id && /^[\w-]{11}$/.test(id) ? id : null;
}
