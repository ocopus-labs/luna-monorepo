/**
 * The Cloudinary public id of one of OUR avatar uploads, from its stored
 * `secure_url`, or null for anything else (a Google profile photo, another
 * cloud's asset, a catalog image). Used by account erasure to delete the
 * asset itself, not just the link (compliance PR-1).
 *
 * `https://res.cloudinary.com/<cloud>/image/upload/[<transformations>/]v<n>/avatars/<id>.<ext>`
 * → `avatars/<id>`. Only the `avatars/` folder (`IMAGE_PURPOSE_CONFIG.avatar`)
 * is accepted, so erasure can never delete a menu photo someone pasted as
 * their avatar. When `cloudName` is given the URL must be on that cloud.
 */
export function avatarPublicIdFromUrl(
  url: string,
  cloudName?: string | null,
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.hostname !== 'res.cloudinary.com') return null;
  const segments = parsed.pathname.split('/').filter(Boolean);
  // <cloud>/image/upload/...
  if (segments.length < 4) return null;
  const [cloud, resource, delivery] = segments;
  if (cloudName && cloud !== cloudName) return null;
  if (resource !== 'image' || delivery !== 'upload') return null;
  let rest = segments.slice(3);
  const version = rest.findIndex((s) => /^v\d+$/.test(s));
  if (version >= 0) {
    rest = rest.slice(version + 1);
  } else {
    // No version segment: drop leading transformation segments.
    while (rest.length && /[,]|^[a-z]{1,3}_/.test(rest[0])) {
      rest = rest.slice(1);
    }
  }
  if (rest.length < 2 || rest[0] !== 'avatars') return null;
  const last = rest[rest.length - 1].replace(/\.[a-z0-9]+$/i, '');
  if (!last) return null;
  const publicId = [...rest.slice(0, -1), last].join('/');
  return /^[A-Za-z0-9_\-/]+$/.test(publicId) ? publicId : null;
}
