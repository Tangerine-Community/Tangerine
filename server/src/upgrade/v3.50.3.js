#!/usr/bin/env node
// 3.50.3 upgrade steps: 0 replace old Plotly dashboard pages, 1 grant `can_access_download_csv` to Admin/Member,
// 2 backfill csv_datasets, 3 repoint CDN URLs at ./libs/ copies, 4 install roster-guard, 5 grant module permissions.
// Every step is idempotent (safe to re-run).
const fs = require('fs')
const path = require('path')

const { grantToRoles, modulePermissionsOf } = require('../modules/module-permissions.js')
const { readRegistry, effectiveModuleIds, siteModuleIds } = require('../modules/module-registry.js')
const { isDeletedGroupError } = require('../util/deleted-group.js')
const { eachGroupRetryTimeouts } = require('../util/each-group-retry-timeouts.js')

const PERMISSION = 'can_access_download_csv'

/** The group doc with the permission added to its Admin and Member roles, or null if unchanged. */
const grantCsvDownload = (group) => grantToRoles(group, ['admin', 'member'], [PERMISSION])

// Step 5: each existing group's Admin role gets the permissions it lacks of the modules THAT GROUP runs
// (site T_MODULES + its registry, minus opt-outs); other roles untouched; effective at next sign-in.
const grantModulePermissions = (group, grant) => grantToRoles(group, ['admin'], grant)

/** groupId => the modules that group runs, by the same rule as GET /api/:groupId/modules. */
const groupModulesOf = (instanceModules) => async (groupId) => {
  const DB = require('../db.js')
  // skip_setup: reading a group's registry must not create a database for a stray groups-db doc.
  return effectiveModuleIds(instanceModules, await readRegistry(new DB(groupId, { skip_setup: true })))
}

const CDN_TO_LIBS = [
  ['https://cdn.jsdelivr.net/npm/echarts@5.5.1/dist/echarts.min.js', './libs/echarts.min.js'],
  ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', './libs/leaflet/leaflet.css'],
  ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', './libs/leaflet/leaflet.js']
]
const REPORT_PAGES = ['editor/index.html', 'client/reports/form.html', 'client/report-core.js']

/** The page with the CDN libraries pointed at ./libs/, or null if it loads none of them. */
function selfHostReportLibs (html) {
  const out = CDN_TO_LIBS.reduce((text, [cdn, local]) => text.split(cdn).join(local), html)
  return out === html ? null : out
}

const OSM_ATTRIBUTION = /(maxZoom: 19, attribution: '© OpenStreetMap contributors')(\r?\n\s*\}\)\.addTo\(map\))/

/** report-core.js with the OSM tile layer sending the page origin as Referer, or null if unchanged. */
function sendTileReferrer (js) {
  const out = js.replace(OSM_ATTRIBUTION, "$1, referrerPolicy: 'strict-origin-when-cross-origin'$2")
  return out === js ? null : out
}

// report-core.js blocks that built cards with innerHTML from uploaded values are swapped for their
// textContent version only where the group's copy matches word for word (edited blocks are kept).
const REPORT_TEXT_ONLY = [
  [`  function renderFieldHeader(container, label, type, total) {
    var card = document.createElement('div');
    card.className = 'tr-card';
    card.innerHTML =
      '<div class="tr-card__title">' + (label || '') + '</div>' +
      '<div class="tr-card__meta">TYPE: <b>' + type + '</b> &nbsp;·&nbsp; ' +
      'Number of uploads containing this field: <b>' + total + '</b></div>';
    container.appendChild(card);
  }`, `  // Field names, input types and answers come from uploaded responses, so every card is built from
  // DOM nodes with textContent, never innerHTML (audit run-3 #37).
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function renderFieldHeader(container, label, type, total) {
    var card = el('div', 'tr-card');
    card.appendChild(el('div', 'tr-card__title', label || ''));
    var meta = el('div', 'tr-card__meta', 'TYPE: ');
    meta.appendChild(el('b', null, type));
    meta.appendChild(document.createTextNode(' \\u00a0\\u00b7\\u00a0 Number of uploads containing this field: '));
    meta.appendChild(el('b', null, total));
    card.appendChild(meta);
    container.appendChild(card);
  }`],
  [`    o.tooltip = { trigger: 'item', formatter: function (p) { return p.value[0] + ', ' + p.value[1]; } };`,
   `    // The tooltip is HTML: show the coordinates as numbers only (audit run-3 #37).
    o.tooltip = { trigger: 'item', formatter: function (p) { return Number(p.value[0]) + ', ' + Number(p.value[1]); } };`],
  [`data: xs.map(function (x, i) { return [x, ys[i]]; })`,
   `data: xs.map(function (x, i) { return [parseFloat(x), parseFloat(ys[i])]; })`],
  [`  function renderNumber(container, value, title) {
    var card = document.createElement('div');
    card.className = 'tr-stat';
    card.innerHTML = '<div class="tr-stat__num">' + value + '</div><div class="tr-stat__label">' + (title || '') + '</div>';
    container.appendChild(card);
  }
  function renderTable(container, labels, values, title) {
    var rows = labels.map(function (l, i) {
      return '<tr><td>' + String(l == null ? '' : l) + '</td><td>' + values[i] + '</td></tr>';
    }).join('');
    var wrap = document.createElement('div');
    wrap.className = 'tr-tablewrap';
    wrap.innerHTML = (title ? '<div class="tr-card__title">' + title + '</div>' : '') +
      '<table class="tr-table"><thead><tr><th>Value</th><th>Frequency</th></tr></thead><tbody>' + rows + '</tbody></table>';
    container.appendChild(wrap);
  }`, `  function renderNumber(container, value, title) {
    var card = el('div', 'tr-stat');
    card.appendChild(el('div', 'tr-stat__num', value));
    card.appendChild(el('div', 'tr-stat__label', title || ''));
    container.appendChild(card);
  }
  function renderTable(container, labels, values, title) {
    var wrap = el('div', 'tr-tablewrap');
    if (title) wrap.appendChild(el('div', 'tr-card__title', title));
    var table = el('table', 'tr-table');
    var head = table.appendChild(el('thead')).appendChild(el('tr'));
    head.appendChild(el('th', null, 'Value'));
    head.appendChild(el('th', null, 'Frequency'));
    var body = table.appendChild(el('tbody'));
    labels.forEach(function (l, i) {
      var tr = body.appendChild(el('tr'));
      tr.appendChild(el('td', null, l == null ? '' : l));
      tr.appendChild(el('td', null, values[i]));
    });
    wrap.appendChild(table);
    container.appendChild(wrap);
  }`]
]

const REPORT_PIE_AND_LOOKUP = [
  [`        var t = x.children[0].content.querySelector('[name*=\\'' + name + '\\']');
        if (t != null) { obj = t; return false; }`, `        if (obj.getAttribute) return;
        var t = Array.prototype.find.call(x.children[0].content.querySelectorAll('[name]'), function (e) { return e.getAttribute('name') === name; });
        if (t) obj = t;`],
  [`  function renderPie(container, labels, values, title) {
    var o = baseOption(title);
    o.tooltip = { trigger: 'item', formatter: '{b}: {c} ({d}%)' };`, `  function escapeText(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function renderPie(container, labels, values, title) {
    var o = baseOption(title);
    // The tooltip is HTML: the choice label is escaped, count and percent are numbers.
    o.tooltip = { trigger: 'item', formatter: function (p) { return escapeText(p.name) + ': ' + Number(p.value) + ' (' + Number(p.percent) + '%)'; } };`]
]

/**
 * The file with each block swapped where it matches word for word, or null if none did. Keeps CRLF.
 * @param {string} js the file text
 * @param {Array<[string, string]>} blocks pairs of [old block, new block], written with LF
 */
function swapBlocks (js, blocks) {
  const crlf = js.includes('\r\n')
  const lf = js.replace(/\r\n/g, '\n')
  const out = blocks.reduce((text, [from, to]) => text.split(from).join(to), lf)
  if (out === lf) { return null }
  return crlf ? out.replace(/\n/g, '\r\n') : out
}

/** report-core.js with its cards built from text, or null if no block matched. Keeps CRLF. */
const reportValuesAsText = js => swapBlocks(js, REPORT_TEXT_ONLY)

/** report-core.js with an escaped pie tooltip and an exact field-name lookup, or null if no block matched. */
const reportPieAndLookup = js => swapBlocks(js, REPORT_PIE_AND_LOOKUP)

const fixReportFile = text => {
  const libs = selfHostReportLibs(text) || text
  const tiles = sendTileReferrer(libs) || libs
  const cards = reportValuesAsText(tiles) || tiles
  const out = reportPieAndLookup(cards) || cards
  return out === text ? null : out
}

const ECHARTS_REPORT = [
  ['editor/index.html', text => text === null || /plotly|responsesByMonthAndFormId/i.test(text) || text.trim() === '<roster-import-app></roster-import-app>'],
  ['client/reports/form.html', text => /plotly/i.test(text)],
  ['client/report-core.js', text => text === null]
]

/** Step 0: copy the ECharts dashboard and report over a group's old ones, and add report-core.js where missing. */
async function copyEchartsReport ({ groupsDir = '/tangerine/groups', sourceDir = '/tangerine/content-sets/default', groupIds } = {}) {
  const ids = groupIds || await require('../groups-list.js')()
  let copied = 0, failed = 0
  for (const id of ids) {
    const groupDir = path.join(groupsDir, id)
    if (!fs.existsSync(path.join(groupDir, 'editor')) && !fs.existsSync(path.join(groupDir, 'client', 'reports'))) { continue }
    for (const [page, replace] of ECHARTS_REPORT) {
      const file = path.join(groupDir, page)
      try {
        if (!fs.existsSync(path.dirname(file))) { continue }
        const source = path.join(sourceDir, page)
        if (!replace(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, fs.readFileSync(source, 'utf8'))) { continue }
        fs.copyFileSync(source, file)
        copied++
        console.log(`ECharts report copied: ${id}/${page}`)
      } catch (e) {
        failed++
        console.log(`FAIL ${id}/${page}: ${e.message || e}`)
      }
    }
  }
  return { copied, failed }
}

async function rewriteGroupReportLibs ({ groupsDir = '/tangerine/groups', groupIds } = {}) {
  const ids = groupIds || await require('../groups-list.js')()
  let rewritten = 0, failed = 0
  for (const id of ids) {
    for (const page of REPORT_PAGES) {
      const file = path.join(groupsDir, id, page)
      if (!fs.existsSync(file)) { continue }
      try {
        const updated = fixReportFile(fs.readFileSync(file, 'utf8'))
        if (!updated) { continue }
        fs.writeFileSync(file, updated)
        rewritten++
        console.log(`report libraries self-hosted: ${id}/${page}`)
      } catch (e) {
        failed++
        console.log(`FAIL ${id}/${page}: ${e.message || e}`)
      }
    }
  }
  return { rewritten, failed }
}

/**
 * 4. Every group database gets the current `_design/roster-guard` (a guard change is inert until the
 *    design document is rewritten); `installGuard` compares the stored source, so current groups are not written.
 */
async function installRosterGuardOnGroups ({ groupIds } = {}) {
  const DB = require('../db.js')
  const { installGuard } = require('../security/validate-doc-update.js')
  const ids = groupIds || await require('../groups-list.js')()
  const result = { created: 0, updated: 0, unchanged: 0, failed: 0 }
  for (const id of ids) {
    try {
      const outcome = await installGuard(new DB(id))
      result[outcome]++
      if (outcome !== 'unchanged') { console.log(`roster guard ${outcome}: ${id}`) }
    } catch (e) {
      result.failed++
      console.log(`FAIL roster guard ${id}: ${e.message || e}`)
    }
  }
  return result
}

/**
 * Move every group's profile-only `registrationToken` into the server-only trust store (the claim path no
 * longer reads the field). Idempotent; a group that times out is tried again, one that fails is counted.
 */
async function backfillLegacyTokensOnGroups ({ groupIds } = {}) {
  const { backfillLegacyTokens } = require('../routes/device-credential-issue.js')
  const ids = groupIds || await require('../groups-list.js')()
  const result = { groups: ids.length, migrated: 0, failed: 0 }
  await eachGroupRetryTimeouts(ids, async id => {
    const { migrated, failed } = await backfillLegacyTokens(id)
    result.migrated += migrated
    result.failed += failed
    if (migrated) { console.log(`legacy tokens migrated into the store: ${id} (${migrated})`) }
  }, async (id, e) => {
    if (await isDeletedGroupError(id, e)) { console.log(`skipped ${id}: the group was deleted, only its folder is left`); return }
    result.failed++
    console.log(`FAIL legacy token backfill ${id}: ${e.message || e}`)
  })
  return result
}

const grantCsvDownloadOnGroups = (groupsDb) =>
  grantOnGroups(groupsDb, grantCsvDownload, `${PERMISSION} to Admin/Member`)

const grantModulePermissionsOnGroups = (groupsDb, modulesFor = groupModulesOf(siteModuleIds())) =>
  grantOnGroups(groupsDb, async group => {
    // A design doc or a doc with no roles is not a group: never read its registry.
    if (!group || !Array.isArray(group.roles)) { return null }
    return grantModulePermissions(group, modulePermissionsOf(await modulesFor(group._id)))
  }, 'module permissions to Admin')

async function grantOnGroups (groupsDb, grantOne, what) {
  const groups = (await groupsDb.allDocs({ include_docs: true })).rows.map(row => row.doc)
  let granted = 0
  let failed = 0
  for (const group of groups) {
    try {
      const updated = await grantOne(group)
      if (!updated) { continue }
      await groupsDb.put(updated)
      granted++
      console.log(`granted ${what}: ${group._id}`)
    } catch (e) {
      failed++
      console.log(`FAIL ${group._id}: ${e.message || e}`)
    }
  }
  return { granted, failed }
}

async function go () {
  const DB = require('../db.js')
  // The roster guard first: the server answers tablets while the upgrade runs.
  const guard = await installRosterGuardOnGroups()
  console.log(`roster guard: ${guard.created} created, ${guard.updated} updated, ${guard.unchanged} unchanged, ${guard.failed} failed.`)
  if (guard.failed) { process.exitCode = 1 }
  // Finding 124: move profile-only registration tokens into the server-only store AFTER the guard is
  // current, so the claim path (now store-only) still resolves genuine legacy codes.
  const tokens = await backfillLegacyTokensOnGroups()
  console.log(`legacy registration tokens: ${tokens.migrated} migrated across ${tokens.groups} group(s), ${tokens.failed} failed.`)
  if (tokens.failed) { process.exitCode = 1 }
  const grant = await grantCsvDownloadOnGroups(new DB('groups'))
  console.log(`${grant.granted} group(s) updated, ${grant.failed} failed.`)
  if (grant.failed) { process.exitCode = 1 }
  const modulePerms = await grantModulePermissionsOnGroups(new DB('groups'))
  console.log(`module permissions: ${modulePerms.granted} group Admin role(s) updated, ${modulePerms.failed} failed.`)
  if (modulePerms.failed) { process.exitCode = 1 }
  const csv = await require('../scripts/backfill-csv-files.js').run({ write: true })
  if (csv.failed) { process.exitCode = 1 }
  const report = await copyEchartsReport()
  console.log(`${report.copied} ECharts report file(s) copied over Plotly pages, ${report.failed} failed.`)
  if (report.failed) { process.exitCode = 1 }
  const libs = await rewriteGroupReportLibs()
  console.log(`${libs.rewritten} report page(s) now load ECharts/Leaflet from ./libs/, ${libs.failed} failed.`)
  if (libs.failed) { process.exitCode = 1 }
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { grantOnGroups, grantCsvDownloadOnGroups, grantModulePermissions, grantModulePermissionsOnGroups, copyEchartsReport, installRosterGuardOnGroups, backfillLegacyTokensOnGroups, grantCsvDownload, selfHostReportLibs, sendTileReferrer, reportValuesAsText, reportPieAndLookup, fixReportFile, rewriteGroupReportLibs }
