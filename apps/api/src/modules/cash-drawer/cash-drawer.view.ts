import { canSeeRevenue } from 'src/lib/auth/roles.constants';
import type {
  CurrentDrawerResponseDto,
  DrawerSessionDetailDto,
  DrawerSessionResponseDto,
} from './dto/cash-drawer-response.dto';

/**
 * The blind count (finance-brief D7, staff-money rule): a role without money
 * access (STAFF, or an unknown role) opens, counts and closes the drawer but
 * never sees what it should hold. These strip, on the server, every figure
 * the drawer computes: the expected amount, the difference, the session
 * totals and the signed movements (which would sum to the same totals). What
 * the caller typed themselves stays: the opening float and their own count.
 */
export function isBlindDrawerViewer(role: string | null | undefined): boolean {
  return !canSeeRevenue(role);
}

export function blindDrawerSession(
  session: DrawerSessionDetailDto,
): DrawerSessionDetailDto {
  return {
    ...session,
    blind: true,
    expectedAmount: null,
    difference: null,
    totals: null,
    movements: [],
  };
}

export function blindCurrentDrawer(
  current: CurrentDrawerResponseDto,
): CurrentDrawerResponseDto {
  return {
    ...current,
    blind: true,
    session: current.session ? blindDrawerSession(current.session) : null,
    lastClosed: current.lastClosed
      ? { ...current.lastClosed, difference: null }
      : null,
  };
}

export function blindSessionResponse(
  response: DrawerSessionResponseDto,
): DrawerSessionResponseDto {
  return { ...response, session: blindDrawerSession(response.session) };
}
