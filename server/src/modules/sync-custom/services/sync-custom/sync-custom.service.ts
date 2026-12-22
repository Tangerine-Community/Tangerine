import { Injectable } from '@nestjs/common';
const DB = require('../../../../db.js')
const clog = require('tangy-log').clog
const log = require('tangy-log').log
const pako = require('pako')



@Injectable()
export class SyncCustomService {

  async processPush(groupId, data) {
    let db = new DB(groupId)
    try {
      // The client uses pako 1.x, which deflates to a binary string, so `data` may
      // arrive as a JS string (one char code per byte). pako 2.x's inflate requires a
      // Uint8Array, so convert a binary string to bytes first.
      const bytes = typeof data === 'string'
        ? Uint8Array.from(data, c => c.charCodeAt(0) & 0xff)
        : data
      const payload = pako.inflate(bytes, { to: 'string' })
      const packet = JSON.parse(payload)
      // Force insert even if doc exists.
      try {
        let doc = await db.get(packet.doc._id)
        packet.doc._rev = doc._rev
      } catch (err) {
        delete packet.doc._rev
      }
      await db.put(packet.doc).catch(err => log.error(err))
      return { status: 'ok'}
    } catch (e) { 
      log.error(e)
    }
  }

  processPull() {

  }
}
