// Default to device-first. Explicit build-time false is a reversible legacy path
// for an emergency release; neither path changes actual account entitlements.
export const LOCAL_FIRST_SCAN = process.env.EXPO_PUBLIC_LOCAL_FIRST_SCAN !== 'false';
