import { Test, TestingModule } from '@nestjs/testing';
import { TangerineConfigService } from './tangerine-config.service';

describe('TangerineConfigService', () => {
  let service: TangerineConfigService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [TangerineConfigService],
    }).compile();

    service = module.get<TangerineConfigService>(TangerineConfigService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('reads the CouchDB admin password from T_COUCHDB_USER_ADMIN_PASS, the name config.defaults.sh and start.sh use', () => {
    const saved = process.env.T_COUCHDB_USER_ADMIN_PASS;
    process.env.T_COUCHDB_USER_ADMIN_PASS = 'from-config-sh';
    try {
      expect(service.config().dbAdminPassword).toBe('from-config-sh');
    } finally {
      if (saved === undefined) delete process.env.T_COUCHDB_USER_ADMIN_PASS;
      else process.env.T_COUCHDB_USER_ADMIN_PASS = saved;
    }
  });
});
