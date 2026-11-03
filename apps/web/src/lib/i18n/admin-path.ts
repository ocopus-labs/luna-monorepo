/** The platform admin console's paths (`/admin`, `/admin/…`): English only. */
export function isAdminPath(pathname: string): boolean {
  return pathname === '/admin' || pathname.startsWith('/admin/');
}
