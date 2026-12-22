import { UserService } from './../user/user.service';
import { Test, TestingModule } from '@nestjs/testing';
import { HttpService } from '@nestjs/axios';
import { GroupService } from './group.service';
import { TangerineConfigService } from '../tangerine-config/tangerine-config.service';
import { DbService } from '../db/db.service';

/**
 * GroupService's four dependencies are all stubbed: a real axios module or DbService would open sockets
 * and a LevelDB directory for a test that only asserts the provider wires up.
 */
describe('GroupService', () => {
  let service: GroupService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GroupService,
        TangerineConfigService,
        UserService,
        { provide: HttpService, useValue: { get: () => undefined, post: () => undefined } },
        { provide: DbService, useValue: { instantiate: () => undefined } }
      ],
    }).compile();

    service = module.get<GroupService>(GroupService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });
});
