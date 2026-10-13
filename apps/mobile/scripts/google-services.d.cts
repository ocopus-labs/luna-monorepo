export function parseAppIdSuffix(raw: string | undefined): string;
export function readGoogleServices(text: string): { projectId: string; packages: string[] };
export function assertGoogleServicesFor(
  text: string,
  packageName: string,
  appId: string,
): { projectId: string; packages: string[] };
