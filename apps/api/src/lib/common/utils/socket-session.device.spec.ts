import { generateKeyPairSync, sign } from 'crypto';
import { DEVICE_SOCKET_SIGNING, deviceSigningPayload } from '@ocopus/domain';
import {
  DEVICE_VERIFIED_HEADER,
  deviceVerifiedStamp,
  readVerifiedDevice,
  type DeviceAuthRecord,
} from 'src/lib/auth/device-auth';
import {
  currentSocketUser,
  getSocketUser,
  resolveSocketUser,
  setSocketDeviceResolver,
  socketDevice,
} from './socket-session.util';

const DEVICE = '3f0c5d8e-8a4b-4c1e-9a77-1d2e3f4a5b6c';

function device() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rec: DeviceAuthRecord = {
    id: DEVICE,
    restaurantId: 'biz-1',
    userId: null,
    kind: 'shared',
    mode: 'kitchen',
    publicKey: publicKey
      .export({ type: 'spki', format: 'der' })
      .toString('base64'),
    keyAlgorithm: 'ed25519',
    revokedAt: null,
    wipeRequestedAt: null,
  };
  const auth = (ts = Date.now()) => ({
    token: 'tok.sig',
    deviceId: DEVICE,
    timestamp: String(ts),
    signature: sign(
      null,
      Buffer.from(
        deviceSigningPayload({
          deviceId: DEVICE,
          timestamp: ts,
          ...DEVICE_SOCKET_SIGNING,
        }),
      ),
      privateKey,
    ).toString('base64url'),
  });
  return { rec, auth };
}

/** A Better Auth stand-in: knows the bound token, checks the stamp. */
function api() {
  return {
    getSession: jest.fn(async ({ headers }: { headers: Headers }) => {
      if (
        headers.get('authorization') === 'Bearer tok.sig' &&
        readVerifiedDevice(headers) === DEVICE
      ) {
        return { user: { id: 'u1' }, session: { id: 's1' } };
      }
      if (headers.get('cookie') === 'session=web')
        return { user: { id: 'web-user' }, session: { id: 's2' } };
      return null;
    }),
  };
}

afterEach(() => setSocketDeviceResolver(null));

describe('socket auth for native apps', () => {
  it('authenticates a token handshake signed by the device', async () => {
    const { rec, auth } = device();
    setSocketDeviceResolver({ findDevice: async () => rec });
    const client = { data: {}, handshake: { headers: {}, auth: auth() } };
    expect(await getSocketUser(client, api())).toEqual({ id: 'u1' });
    expect(socketDevice(client)).toMatchObject({
      id: DEVICE,
      restaurantId: 'biz-1',
      kind: 'shared',
    });
  });

  it('is anonymous with a bad signature, a stale one or no registry', async () => {
    const { rec, auth } = device();
    const a = api();
    expect(await resolveSocketUser(a, {}, auth())).toBeNull(); // no resolver wired: fail closed
    setSocketDeviceResolver({ findDevice: async () => rec });
    expect(
      await resolveSocketUser(a, {}, { ...auth(), signature: 'AAAA' }),
    ).toBeNull();
    expect(
      await resolveSocketUser(a, {}, auth(Date.now() - 60 * 60_000)),
    ).toBeNull();
    expect(a.getSession).not.toHaveBeenCalled();
  });

  it('never falls back to cookies when a token is presented', async () => {
    const { rec, auth } = device();
    setSocketDeviceResolver({ findDevice: async () => rec });
    expect(
      await resolveSocketUser(
        api(),
        { cookie: 'session=web' },
        { ...auth(), signature: 'AAAA' },
      ),
    ).toBeNull();
  });

  it('ignores a forged internal stamp on a browser handshake', async () => {
    const a = api();
    const headers = {
      authorization: 'Bearer tok.sig',
      [DEVICE_VERIFIED_HEADER]: deviceVerifiedStamp(DEVICE),
    };
    expect(await resolveSocketUser(a, headers)).toBeNull();
    const seen = a.getSession.mock.calls[0][0].headers as Headers;
    expect(seen.get(DEVICE_VERIFIED_HEADER)).toBeNull();
  });

  it('keeps browser cookie sockets working', async () => {
    expect(await resolveSocketUser(api(), { cookie: 'session=web' })).toEqual({
      id: 'web-user',
    });
  });

  it('re-checks the device on every privileged message: revoked → anonymous', async () => {
    const { rec, auth } = device();
    let current: DeviceAuthRecord = rec;
    setSocketDeviceResolver({ findDevice: async () => current });
    const a = api();
    const client = { data: {}, handshake: { headers: {}, auth: auth() } };
    expect(await currentSocketUser(client, a)).toEqual({ id: 'u1' });
    current = { ...rec, revokedAt: new Date() };
    expect(await currentSocketUser(client, a)).toBeNull();
  });
});
