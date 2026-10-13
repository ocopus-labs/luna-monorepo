import { readWhatsappConfig, type WhatsappConfig } from './whatsapp-config';
import {
  DisabledWhatsappProvider,
  WhatsappProvider,
} from './whatsapp-provider';
import { FakeWhatsappProvider } from './fake-whatsapp.provider';
import { MetaCloudWhatsappProvider } from './meta-cloud-whatsapp.provider';

export * from './whatsapp-provider';
export * from './whatsapp-config';
export * from './fake-whatsapp.provider';
export * from './meta-cloud-whatsapp.provider';
export * from './meta-webhook';
export * from './recipient-address';

/** The provider the config selects (`meta` only with its sending vars set). */
export function createWhatsappProvider(
  config: WhatsappConfig = readWhatsappConfig(),
): WhatsappProvider {
  if (config.provider === 'fake') return new FakeWhatsappProvider();
  if (
    config.provider === 'meta' &&
    config.phoneNumberId &&
    config.accessToken
  ) {
    return new MetaCloudWhatsappProvider({
      phoneNumberId: config.phoneNumberId,
      accessToken: config.accessToken,
      graphVersion: config.graphVersion,
    });
  }
  return new DisabledWhatsappProvider();
}
