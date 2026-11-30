import { createContext, useContext } from 'react';
import { Platform } from 'react-native';
import { useBreakpoint } from '../../hooks/useBreakpoint';

/**
 * Responsive navigation chrome for the WEB desktop layout (2026-11-30).
 *
 * At the desktop breakpoint (useBreakpoint().isDesktop, ≥768) web shows
 * MainDrawer as a PERMANENT sidebar that already lists every bottom-tab
 * destination. Drawing the mobile bottom tab bar under it as well duplicated
 * the navigation and stretched a 390px phone bar across the page. So on web
 * desktop:
 *   • screens inside MainDrawer → 'sidebar': the sidebar is the navigation,
 *     no bottom bar and no bottom reserve.
 *   • root-stack screens (CardDetail / SearchResults / TutorialDetail /
 *     TutorialSimulation) sit outside the drawer → 'top-tabs': the same tab
 *     registry renders as a compact row under the app bar, so every entry
 *     stays one click away without a bottom bar.
 *
 * Everything else is unchanged: native (phones and tablets, any width) and
 * web below 768 keep the original bottom tab bar ('bottom-tabs').
 */
export type ShellNavMode = 'bottom-tabs' | 'sidebar' | 'top-tabs';

/** True for screens rendered inside MainDrawer (provided by AppNavigator). */
export const DrawerHostContext = createContext(false);

export function resolveShellNavMode(params: { platform: string; isDesktop: boolean; inDrawer: boolean }): ShellNavMode {
  if (params.platform !== 'web' || !params.isDesktop) return 'bottom-tabs';
  return params.inDrawer ? 'sidebar' : 'top-tabs';
}

export function useShellNavMode(): ShellNavMode {
  const inDrawer = useContext(DrawerHostContext);
  const { isDesktop } = useBreakpoint();
  return resolveShellNavMode({ platform: Platform.OS, isDesktop, inDrawer });
}
