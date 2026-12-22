import { DeviceService } from './device.service';

/**
 * Which device a tablet says it is: the localhost sandbox `device1` shortcut must not be reachable
 * for a device with a real identity. Karma runs on localhost, so these tests sit inside that condition.
 */
describe('DeviceService.getDevice identity', () => {
  const realDevice = {
    _id: 'a3f1c2d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
    collection: 'Device',
    token: 'a-real-token',
    key: 'a-real-key',
    claimed: true,
    syncLocations: [{ level: 'school', value: 'NUNGWI' }]
  };

  const svc = (lockBoxDevice: any, variables: any = {}) => {
    const lockBoxService: any = {
      getOpenLockBox: () => {
        if (!lockBoxDevice) { throw new Error('no lock box open'); }
        return { contents: { device: lockBoxDevice } };
      }
    };
    const variableService: any = { get: async (key: string) => variables[key] };
    return new DeviceService(null as any, variableService, lockBoxService, null as any);
  };

  afterEach(() => { delete (window as any).isCordovaApp; });

  it('reports the REAL registered device, even though the APK serves from localhost', async () => {
    // THE BITE. Karma's hostname is already `localhost`, and an APK sets isCordovaApp — so this is
    // exactly the field condition that was returning `device1` to 821 tablets.
    (window as any).isCordovaApp = true;
    const device = await svc(realDevice).getDevice();
    expect(device._id).toBe(realDevice._id);
    expect(device.token).toBe(realDevice.token);
  });

  it('never claims to be device1 on a cordova build that has no registration yet', async () => {
    // An unregistered APK must report nothing rather than borrow the fleet-wide fake: a wrong
    // identity is worse than an absent one, because it is indistinguishable from a real one.
    (window as any).isCordovaApp = true;
    const device = await svc(null).getDevice();
    expect(device._id).not.toBe('device1');
  });

  it('still hands the dev sandbox its fake when there is no lock box and no cordova', async () => {
    // ADMIT CASE. The shortcut exists so a browser sandbox can run without registering; breaking
    // that would trade one silent failure for another.
    delete (window as any).isCordovaApp;
    const device = await svc(null).getDevice();
    expect(device._id).toBe('device1');
  });

  /**
   * Improved sync never opens a lock box, so its device id is the per-install UUID kept in the
   * variables database under `improved-device-id` (`ImprovedCredentialService.getDeviceId()`).
   */
  describe('on Improved sync, where no lock box is ever opened', () => {
    const improvedId = '7c1e9a30-2b44-4f7e-9d61-8e2a55b0c4f9';

    it('reports the Improved device UUID rather than nothing', async () => {
      (window as any).isCordovaApp = true;
      const device = await svc(null, { 'improved-device-id': improvedId }).getDevice();
      expect(device._id).toBe(improvedId);
    });

    it('still carries the encryption key, or the shared database stops opening', async () => {
      // Not decoration: `DB()` runs `pouch.crypto(key)` when truthy, so dropping `key: 'test'` would
      // make the encrypted shared user database unreadable.
      (window as any).isCordovaApp = true;
      const device = await svc(null, { 'improved-device-id': improvedId }).getDevice();
      expect(device.key).toBe('test');
    });

    it('prefers a real lock box device over the Improved id', async () => {
      // Ordering matters: a registered legacy device knows its own token and locations; the Improved
      // id knows only an id. The richer answer wins when both are available.
      (window as any).isCordovaApp = true;
      const device = await svc(realDevice, { 'improved-device-id': improvedId }).getDevice();
      expect(device._id).toBe(realDevice._id);
    });

    it('leaves the dev sandbox alone when there is no Improved id yet', async () => {
      // ADMIT CASE, again. A developer's browser that has never synced has no `improved-device-id`,
      // and must still get the sandbox fake rather than an empty device.
      delete (window as any).isCordovaApp;
      const device = await svc(null, {}).getDevice();
      expect(device._id).toBe('device1');
    });
  });
});
