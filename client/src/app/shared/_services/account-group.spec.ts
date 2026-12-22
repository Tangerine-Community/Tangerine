/**
 * A local account belongs to the group whose app made it; sign-in from another group's app is
 * refused, and accounts made before the group stamp are always admitted.
 * Import '../../app.module' first: UserService import cycle.
 */
import '../../app.module'
import { UserService } from './user.service'

const HERE = 'group-aaaa'
const OTHER = 'group-bbbb'

function makeService(accounts: any[], profiles: { [uuid: string]: any } = {}): any {
  const service: any = Object.create(UserService.prototype)
  service.usersDb = {
    allDocs: async () => ({ rows: accounts.map(doc => ({ doc })) }),
    post: async (doc) => { service.posted = doc }
  }
  service.appConfigService = { getAppConfig: async () => ({ groupId: HERE }) }
  service.getUserDatabase = async () => ({
    get: async (id) => { if (!profiles[id]) { throw Object.assign(new Error('missing'), { status: 404 }) } return profiles[id] }
  })
  return service
}

describe('belongsToAnotherGroup — a local account stays in the app that made it', () => {

  // ADMIT FIRST. A check that refuses everyone would pass every refusal test below and lock every
  // teacher out of her own app.
  it('admits an account made by this group\'s app', async () => {
    const service = makeService([{ _id: 'siti', username: 'siti', groupId: HERE, userUUID: 'p1' }])
    expect(await service.belongsToAnotherGroup('siti')).toBe(false)
  })

  it('refuses an account made by another group\'s app', async () => {
    const service = makeService([{ _id: 'siti', username: 'siti', groupId: OTHER, userUUID: 'p1' }])
    expect(await service.belongsToAnotherGroup('siti')).toBe(true)
  })

  // An older account carries no stamp. Its profile may name an old site's group after the group
  // moved, so the profile is not evidence: the teacher signs in as before.
  it('admits an unstamped (older) account, whatever group its profile names', async () => {
    const accounts = [{ _id: 'siti', username: 'siti', userUUID: 'p1' }]
    expect(await makeService(accounts, { p1: { _id: 'p1', groupId: OTHER } }).belongsToAnotherGroup('siti')).toBe(false)
    expect(await makeService(accounts, { p1: { _id: 'p1', groupId: HERE } }).belongsToAnotherGroup('siti')).toBe(false)
    expect(await makeService(accounts).belongsToAnotherGroup('siti')).toBe(false)
  })

  it('says false for a name that is not on this device', async () => {
    expect(await makeService([]).belongsToAnotherGroup('nobody')).toBe(false)
  })
})

describe('login refuses an account from another group\'s app', () => {

  function loginService(foreign: boolean): any {
    const service: any = Object.create(UserService.prototype)
    service.doesUserExist = async () => true
    service.confirmPassword = async () => true
    service.belongsToAnotherGroup = async () => foreign
    service.appConfigService = { getAppConfig: async () => ({ groupId: HERE, syncProtocol: '1' }) }
    service.getUserAccount = async () => ({ _id: 'siti', username: 'siti' })
    service.setCurrentUser = jasmine.createSpy('setCurrentUser').and.callFake(async () => { throw new Error('stop here') })
    return service
  }

  it('does not open the session', async () => {
    const service = loginService(true)
    expect(await service.login('siti', 'pw')).toBe(false)
    expect(service.setCurrentUser).not.toHaveBeenCalled()
  })

  // Admit: the same account in its own app goes on to open the session.
  it('goes on to open the session for this group\'s account', async () => {
    const service = loginService(false)
    await expectAsync(service.login('siti', 'pw')).toBeRejectedWithError('stop here')
    expect(service.setCurrentUser).toHaveBeenCalled()
  })
})

describe('create stamps the account with this app\'s group', () => {
  it('writes groupId on a new account', async () => {
    const service = makeService([])
    service.config = { syncProtocol: '1', groupId: HERE }
    service.hashValue = (v) => 'hash:' + v
    service.createUserDatabase = async () => ({ put: async () => ({}) })
    service.variableService = { set: async () => {} }
    await service.create({ username: 'siti', password: 'pw', securityQuestionResponse: '' })
    expect(service.posted.groupId).toBe(HERE)
  })
})

describe('create refuses an account without a password', () => {
  function creator(config: any): any {
    const service = makeService([])
    service.config = { syncProtocol: '1', groupId: HERE, ...config }
    service.hashValue = (v) => 'hash:' + v
    service.createUserDatabase = jasmine.createSpy('createUserDatabase').and.returnValue(Promise.resolve({ put: async () => ({}) }))
    service.variableService = { set: async () => {} }
    return service
  }
  const signup = (password: any) => ({ username: 'siti', password, securityQuestionResponse: '' })

  it('writes nothing for an empty or missing password', async () => {
    for (const config of [{}, { syncCompatibilityMode: 'improved' }, { syncCompatibilityMode: 'improved', noPassword: true }]) {
      for (const password of ['', undefined]) {
        const service = creator(config)
        await expectAsync(service.create(signup(password))).toBeRejected()
        expect(service.createUserDatabase).not.toHaveBeenCalled()
        expect(service.posted).toBeUndefined()
      }
    }
  })

  it('ADMIT: an account with a password is created', async () => {
    const service = creator({ syncCompatibilityMode: 'improved' })
    await service.create(signup('pw'))
    expect(service.posted._id).toBe('siti')
  })

  it('ADMIT: an older group set to "No password" still registers without one', async () => {
    const service = creator({ noPassword: true })
    await service.create(signup(''))
    expect(service.posted._id).toBe('siti')
  })
})
