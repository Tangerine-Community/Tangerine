const fs = require('fs')
const os = require('os')
const path = require('path')
const { ensureSshKey } = require('./ssh-key.js')

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sshkey-'))
const KEY = ['-----BEGIN OPENSSH PRIVATE KEY-----', 'abc', '-----END OPENSSH PRIVATE KEY-----', ''].join('\n')

describe('ensureSshKey', () => {
  test('keeps any non-empty key file: no ssh-keygen, the file is untouched, permissions hardened', async () => {
    for (const content of [KEY, 'something ssh-keygen would not write']) {
      const dir = tmp()
      const key = path.join(dir, 'id_rsa')
      fs.writeFileSync(key, content)
      const exec = jest.fn().mockResolvedValue({})
      expect(await ensureSshKey({ dir, host: 'h', exec })).toBe('kept')
      expect(exec.mock.calls.map((c) => c[0])).toEqual([`chmod 600 '${key}'`])
      expect(fs.readFileSync(key, 'utf8')).toBe(content)
    }
  })

  test('creates a key only when there is none or the mounted file is empty', async () => {
    for (const content of [undefined, '']) {
      const dir = tmp()
      const key = path.join(dir, 'id_rsa')
      if (content !== undefined) fs.writeFileSync(key, content)
      const exec = jest.fn().mockResolvedValue({})
      expect(await ensureSshKey({ dir, host: 'pro.ddev.site', exec })).toBe('created')
      const cmds = exec.mock.calls.map((c) => c[0])
      expect(cmds[0]).toContain('ssh-keygen -t rsa -b 4096')
      expect(cmds[0]).toContain('tangerine@pro.ddev.site')
      expect(cmds.join('\n')).toContain(`> '${key}'`)
      expect(cmds[cmds.length - 1]).toBe(`chmod 600 '${key}'`)
    }
  })

  test('a key path that is not a file (docker made a directory for a missing mount) fails, never overwrites', async () => {
    const dir = tmp()
    fs.mkdirSync(path.join(dir, 'id_rsa'))
    const exec = jest.fn().mockResolvedValue({})
    await expect(ensureSshKey({ dir, host: 'h', exec })).rejects.toThrow(/not a file/)
    expect(exec).not.toHaveBeenCalled()
  })
})
