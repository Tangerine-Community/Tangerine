/**
 * move-photos-to-files writes the photos stored inside responses to client-uploads and leaves a marker as the answer.
 * Runs the real script against a small CouchDB stand-in and a temporary content folder.
 */
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const SCRIPT = path.join(__dirname, 'move-photos-to-files.js');
const GROUP = 'group-a';

const jpeg = (fill, size) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
    Buffer.alloc(size, fill),
    Buffer.from([0xff, 0xd9]),
  ]);
const uri = (bytes, type = 'jpeg') =>
  `data:image/${type};base64,${bytes.toString('base64')}`;
const photo = (name, value) => ({
  tagName: 'TANGY-PHOTO-CAPTURE',
  name,
  value,
});
const response = (_id, ...inputs) => ({
  _id,
  _rev: '1-x',
  type: 'response',
  items: [{ id: 'item_1', inputs }],
});
const clone = (value) => JSON.parse(JSON.stringify(value));

const A = jpeg(1, 90000);
const B = jpeg(2, 3000);
const C = jpeg(3, 3000);

let root, groupDir, uploads, docs, puts, refuse, server;

beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'move-photos-'));
  groupDir = path.join(root, 'groups', GROUP);
  uploads = path.join(groupDir, 'client', 'client-uploads');
  fs.mkdirSync(path.join(groupDir, 'client'), { recursive: true });
  fs.mkdirSync(path.join(root, 'content'));
  fs.symlinkSync(
    path.join(groupDir, 'client'),
    path.join(root, 'content', GROUP),
    'junction',
  );
  docs = {};
  puts = [];
  refuse = null;
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://couch');
    const answer = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'GET' && url.pathname === `/${GROUP}/_all_docs`) {
      const start = JSON.parse(url.searchParams.get('startkey') || '""');
      const from = Object.keys(docs)
        .sort()
        .filter((id) => id >= start)
        .slice(Number(url.searchParams.get('skip') || 0));
      return answer(200, {
        rows: from
          .slice(0, Number(url.searchParams.get('limit')))
          .map((id) => ({ id, doc: docs[id] })),
      });
    }
    if (req.method === 'PUT') {
      const id = decodeURIComponent(url.pathname.split('/')[2]);
      let body = '';
      req
        .on('data', (data) => {
          body += data;
        })
        .on('end', () => {
          if (refuse === id)
            return answer(409, {
              error: 'conflict',
              reason: 'Document update conflict.',
            });
          puts.push(id);
          docs[id] = JSON.parse(body);
          answer(201, { ok: true });
        });
      return;
    }
    answer(404, { error: 'not_found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(root, { recursive: true, force: true });
});

async function run(...args) {
  const env = {
    ...process.env,
    T_COUCHDB_ENDPOINT: `http://admin:s3cret@127.0.0.1:${server.address().port}/`,
    CONTENT_ROOT: path.join(root, 'content'),
  };
  const child = spawn(process.execPath, [SCRIPT, ...args], { env });
  let output = '';
  child.stdout.on('data', (data) => {
    output += data;
  });
  child.stderr.on('data', (data) => {
    output += data;
  });
  const code = await new Promise((resolve) => child.on('close', resolve));
  return { code, output };
}

const answerOf = (id, index = 0) => docs[id].items[0].inputs[index].value;

describe('move-photos-to-files', () => {
  it('only counts without --apply', async () => {
    docs.a = response('a', photo('pic', uri(A)));
    const { code, output } = await run(GROUP);
    expect(output).toMatch(/would move 1 photos .* from 1 responses/);
    expect(output).toMatch(/nothing was changed/);
    expect(code).toBe(0);
    expect(puts).toEqual([]);
    expect(fs.existsSync(uploads)).toBe(false);
  }, 30000);

  it('writes each photo byte for byte and changes nothing else in the response', async () => {
    docs.a = response(
      'a',
      { tagName: 'TANGY-INPUT', name: 'q1', value: 'data stays' },
      photo('pic', uri(A)),
      photo('pic2', uri(B)),
    );
    const expected = clone(docs.a);
    expected.items[0].inputs[1].value = 'blob:file:///client-uploads/pic_a.jpg';
    expected.items[0].inputs[2].value =
      'blob:file:///client-uploads/pic2_a.jpg';
    const { code } = await run(GROUP, '--apply');
    expect(code).toBe(0);
    expect(docs.a).toEqual(expected);
    expect(fs.readFileSync(path.join(uploads, 'pic_a.jpg')).equals(A)).toBe(
      true,
    );
    expect(fs.readFileSync(path.join(uploads, 'pic2_a.jpg')).equals(B)).toBe(
      true,
    );
    expect(fs.readdirSync(uploads).sort()).toEqual(['pic2_a.jpg', 'pic_a.jpg']);
  }, 30000);

  it('reads every page', async () => {
    for (let i = 0; i < 45; i++)
      docs[`p${i}`] = response(`p${i}`, photo('pic', uri(B)));
    const { output } = await run(GROUP, '--apply');
    expect(output).toMatch(
      /moved 45 photos .* from 45 responses; read 45 documents/,
    );
    expect(
      Object.keys(docs).every((id) => answerOf(id).startsWith('blob:file')),
    ).toBe(true);
  }, 30000);

  it('leaves and names what it cannot move safely', async () => {
    fs.mkdirSync(uploads);
    fs.writeFileSync(path.join(uploads, 'pic_taken.jpg'), 'someone else');
    docs.png = response('png', photo('pic', uri(B, 'png')));
    docs.unsafe = response('unsafe', photo('../x', uri(B)));
    docs.damaged = response(
      'damaged',
      photo('pic', 'data:image/jpeg;base64,/9j/@@@'),
    );
    docs.taken = response('taken', photo('pic', uri(B)));
    const before = clone(docs);
    const { output } = await run(GROUP, '--apply');
    for (const id of Object.keys(before))
      expect(output).toMatch(new RegExp(`left ${id} `));
    expect(docs).toEqual(before);
    expect(fs.readFileSync(path.join(uploads, 'pic_taken.jpg'), 'utf8')).toBe(
      'someone else',
    );
    expect(fs.readdirSync(path.join(groupDir, 'client'))).toEqual([
      'client-uploads',
    ]);
  }, 30000);

  it('ignores answers that are not stored photos', async () => {
    docs.signature = response('signature', {
      tagName: 'TANGY-SIGNATURE',
      name: 's',
      value: uri(B),
    });
    docs.empty = response('empty', photo('pic', ''), photo('pic2', null));
    docs.file = response('file', photo('pic', 'blob:file:///old'));
    docs.issue = { _id: 'issue', type: 'issue', events: [] };
    await run(GROUP, '--apply');
    expect(puts).toEqual([]);
  }, 30000);

  it('keeps the second of two different photos with one question name', async () => {
    docs.dup = response('dup', photo('pic', uri(B)), photo('pic', uri(C)));
    await run(GROUP, '--apply');
    expect(answerOf('dup', 0)).toMatch(/^blob:file/);
    expect(answerOf('dup', 1)).toBe(uri(C));
    expect(fs.readFileSync(path.join(uploads, 'pic_dup.jpg')).equals(B)).toBe(
      true,
    );
  }, 30000);

  it('exits 2 when a response could not be saved, and a second run finishes it', async () => {
    docs.a = response('a', photo('pic', uri(A)));
    refuse = 'a';
    const first = await run(GROUP, '--apply');
    expect(first.output).toMatch(/NOT SAVED a: 409/);
    expect(first.code).toBe(2);
    expect(answerOf('a')).toBe(uri(A));
    refuse = null;
    const second = await run(GROUP, '--apply');
    expect(second.code).toBe(0);
    expect(answerOf('a')).toMatch(/^blob:file/);
  }, 30000);

  it('all takes every group, and a second run changes nothing', async () => {
    docs.a = response('a', photo('pic', uri(A)));
    await run('all', '--apply');
    expect(puts).toEqual(['a']);
    await run('all', '--apply');
    expect(puts).toEqual(['a']);
    expect(fs.readFileSync(path.join(groupDir, '.gitignore'), 'utf8')).toBe(
      'client-uploads/\n',
    );
  }, 30000);

  it('stops for a group without a content folder, and never prints the password', async () => {
    const { code, output } = await run('group-missing', '--apply');
    expect(output).toMatch(/group-missing: STOPPED/);
    expect(output).not.toMatch(/s3cret/);
    expect(code).toBe(2);
  }, 30000);

  it('prints the usage without a group', async () => {
    const { code, output } = await run();
    expect(output).toMatch(/Usage:/);
    expect(code).toBe(1);
  }, 30000);
});
