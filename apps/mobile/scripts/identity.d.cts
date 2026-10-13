export interface AppIdentity {
  appId: string;
  appName: string;
  appLinkHost: string;
}
export declare const IDENTITY_FILE: string;
export declare function parseProperties(text: string): Record<string, string>;
export declare function parseIdentity(
  text: string,
  env?: Record<string, string | undefined>,
): AppIdentity;
export declare function readIdentity(env?: Record<string, string | undefined>): AppIdentity;
