/**
 * Release routes: APK, PWA, online survey app.
 * Never build a command string: launch with `execFile` and an argument array (`sanitize-filename` is not a shell guard);
 * `sanitize` stays only on values that name a directory. See `releases.spec.js`.
 */
const DB = require('./db.js');
const GROUPS_DB = new DB('groups');
const util = require('util')
const fs = require('fs-extra')
const execFile = util.promisify(require('child_process').execFile)
const sanitize = require('sanitize-filename');
const { containedPath } = require('./util/safe-names.js')
const { mutateGroupDoc } = require('./util/mutate-group-doc.js')
const { stampFormVersions, versionAt } = require('./forms/form-version')
// The release scripts splice these into `sed "s#X#<value>#g"`, so refuse a plain-shape violation first.
// The free-text app name refuses only sink-breakers: `#` `\` `&` (sed), `"` (JSON), `<` `>` (config.xml), control chars.
const SAFE_APP_NAME = /^[^#\\&"<>\u0000-\u001f\u007f]{1,200}$/
// An online survey title reaches its script only as a jq --arg, never as sed text, so `#` is allowed.
const SAFE_SURVEY_TITLE = /^[^\\&"<>\u0000-\u001f\u007f]{1,200}$/
const SAFE_PACKAGE_NAME = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/
const SAFE_RELEASE_TYPE = /^[A-Za-z0-9_-]{1,32}$/
// A form id is a directory name and lands in sed text and rm/cp operands in the survey release.
// sanitize-filename keeps `$ ( ) # ;` and spaces, which ran a command on the rig (audit run-3 #29).
const SAFE_FORM_ID = /^[A-Za-z0-9_-]{1,128}$/
// The APK's hot-code-push update is unsigned, so its URL must be https (audit run-3 #22). Owner
// ruling: production always runs https; http is allowed only for a localhost development server.
const apkUpdateUrlIsSafe = (protocol, host) => protocol === 'https' ||
	(protocol === 'http' && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(host)))
// Version tag and build id become file names, archive paths and a git tag name: a slash or `..`
// leaves the archive directory and a leading `-` is a git option. Plain names only.
const SAFE_RELEASE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const isSafeReleaseName = (value) => typeof value === 'string' && SAFE_RELEASE_NAME.test(value)
// The version tag is typed by a person, so it is cleaned rather than refused: every run of other
// characters becomes `-`, runs of dots collapse, leading `-`/`.` go. An empty result is refused.
const cleanReleaseName = (value) => String(value ?? '').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/\.{2,}/g, '.').replace(/-{2,}/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 64)
const PACKAGENAME = "org.rti.tangerine"
const APPNAME = "Tangerine"
const log = require('tangy-log').log;

const RELEASES_DIR = '/tangerine/client/releases'

// form-version is set by prod and online survey releases, before the release copies the forms: the version
// tag, never the build id (the secret part of the release URL).
// A failed stamp must not block a release: log it and ship the forms as they are.
const stampForms = (groupId, version, formIds) => {
	try {
		stampFormVersions({ groupDir: `/tangerine/groups/${groupId}`, ...(formIds && { formIds }), version })
	} catch (error) {
		log.warn(`form-version not stamped for ${groupId}: ${error.message}`)
	}
}

// The release history is appended through mutateGroupDoc; a failed save is thrown, not swallowed.
// The git tag stays best-effort.
const saveReleaseInfo = async(groupId, build,releaseType, buildId,versionTag, releaseNotes) => {
	const tangerineVersion = process.env.T_VERSION;
	await mutateGroupDoc(GROUPS_DB, groupId, (myGroup) => {
		myGroup.releases = [...(myGroup.releases || []), { build, releaseType, buildId, versionTag, releaseNotes, tangerineVersion,date: Date.now()}];
	});
	try {
		// `cd <group> && git tag <buildId>` was a shell command carrying a request value. The tag name
		// is an argument and the directory is the working directory; neither is parsed by anything.
		await execFile('git', ['tag', String(buildId)], { cwd: `/tangerine/groups/${sanitize(groupId)}` })
	} catch (error) {
		console.error(error);
	}
}

/**
 * The APK build is long-running and deliberately not awaited (the browser polls a status file);
 * output is appended to /apk.log on both success and failure.
 */
function runApkBuild (args) {
	execFile('./release-apk.sh', args, { cwd: '/tangerine/server/src/scripts', maxBuffer: 64 * 1024 * 1024 })
		.then(({ stdout, stderr }) => fs.appendFile('/apk.log', `${stdout || ''}${stderr || ''}`))
		.catch(async (error) => {
			try { await fs.appendFile('/apk.log', `${error.stdout || ''}${error.stderr || ''}${error.message || error}\n`) } catch (e) { /* the log is best effort */ }
			log.error(error)
		})
}

const releaseAPK =async (req, res, next) => {
	// @TODO Make sure user is member of group.
	try {
		const group = sanitize(req.params.group)
		const {releaseType, releaseNotes, buildId} = req.body;
		const versionTag = cleanReleaseName(req.body.versionTag)
		const config = JSON.parse(await fs.readFile(`/tangerine/groups/${group}/client/app-config.json`, "utf8"));
		const packageName = config.packageName? config.packageName: PACKAGENAME
		const appName = config.appName ? config.appName: APPNAME
		if (!SAFE_PACKAGE_NAME.test(String(packageName)) || !SAFE_APP_NAME.test(String(appName)) || !SAFE_RELEASE_TYPE.test(String(releaseType)) || !isSafeReleaseName(versionTag) || !isSafeReleaseName(buildId)) {
			log.warn(`Refusing APK release for ${group}: packageName, appName, releaseType, versionTag or buildId has an unsafe shape`)
			return res.send({ statusCode: 400, data: 'Invalid packageName, appName, releaseType, versionTag or buildId' })
		}
		if (!apkUpdateUrlIsSafe(process.env.T_PROTOCOL, process.env.T_HOST_NAME)) {
			log.warn(`Refusing APK release for ${group}: T_PROTOCOL must be https (http only for localhost)`)
			return res.send({ statusCode: 400, data: 'APK releases need T_PROTOCOL=https; tablets would fetch unsigned app updates over http' })
		}
		const args = [
			group,
			`/tangerine/groups/${group}/client`,
			String(releaseType),
			process.env.T_PROTOCOL,
			process.env.T_HOST_NAME,
			String(packageName),
			String(appName),
			String(buildId),
			String(versionTag)
		]
		log.info(`in release-apk, group: ${group} releaseType: ${releaseType} buildId: ${buildId}`)
		// Restore the full build invocation in docker logs. No secrets here -- signing/keystore
		// password stays inside release-apk.sh's private build.json, never in these args.
		log.info(`release-apk command: ./release-apk.sh ${args.join(' ')}`)
		if (releaseType === 'prod') stampForms(group, versionTag)
		runApkBuild(args)
		await saveReleaseInfo(group, 'APK', releaseType, buildId, versionTag, releaseNotes)
		res.send({ statusCode: 200, data: 'ok', buildId, versionTag})
	} catch (error) {
		console.log({error})
		next(error)
	}
}

const releasePWA = async (req, res)=>{
	// @TODO Make sure user is member of group.
	try {
		const group = sanitize(req.params.group)
		const {releaseType, releaseNotes, buildId} = req.body || {};
		const versionTag = cleanReleaseName((req.body || {}).versionTag)
		if (!SAFE_RELEASE_TYPE.test(String(releaseType)) || !isSafeReleaseName(versionTag) || !isSafeReleaseName(buildId)) {
			log.warn(`Refusing PWA release for ${group}: releaseType, versionTag or buildId has an unsafe shape`)
			return res.send({ statusCode: 400, data: 'Invalid releaseType, versionTag or buildId' })
		}
		log.info(`RELEASING PWA: group ${group} releaseType ${releaseType} buildId ${buildId}`)
		if (releaseType === 'prod') stampForms(group, versionTag)
		await execFile('release-pwa', [
			group,
			`/tangerine/groups/${group}/client`,
			String(releaseType),
			String(buildId),
			String(versionTag)
		])
		await saveReleaseInfo(group, 'PWA', releaseType, buildId, versionTag, releaseNotes)
		res.send({ statusCode: 200, data: 'ok', buildId, versionTag})
	} catch (error) {
		console.error(error)
		// release-pwa.sh refuses while another release of this group holds its lock: say so, so the
		// editor does not report a busy group as a release that "took too long".
		if (/already in progress/.test(String(error.stdout || ''))) {
			return res.send({ statusCode: 409, data: 'Another PWA release for this group is already in progress. Please try again in 2 minutes.' })
		}
		res.send({ statusCode: 500, data: error })
	}
}

const releaseOnlineSurveyApp = async(req, res) => {
	// @TODO Make sure user is member of group.
	const groupId = sanitize(req.params.groupId)
	const formId = sanitize(req.params.formId)
	const releaseType = sanitize(req.params.releaseType)
	// The app name is shown to people and legitimately contains spaces, which is why it used to be
	// wrapped in quotes -- and quoting is exactly what an argument array removes the need for.
	const appName = String(req.params.appName)

	const uploadKey = String(req.params.uploadKey ? req.params.uploadKey : (req.body || {}).uploadKey)
	// The app-config uploadKey must equal the group doc's stored key (a uuidV4), or every submission 401s:
	// reject a placeholder or empty key here so the publish fails loudly.
	if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uploadKey)) {
		log.warn(`Refusing online survey release ${groupId}/${formId}: uploadKey is not a valid key (${uploadKey})`)
		return res.send({ statusCode: 400, data: `Invalid uploadKey: expected the key from publishSurvey, got "${uploadKey}"` })
	}
	// Was interpolated raw -- not even sanitised -- straight into the command. It is a flag: send a
	// flag.
	const requireAccessCode = (req.body || {}).locked ? 'true' : 'false'
	if (!SAFE_SURVEY_TITLE.test(appName) || !SAFE_RELEASE_TYPE.test(releaseType) || !SAFE_FORM_ID.test(String(req.params.formId))) {
		log.warn(`Refusing online survey release ${groupId}/${formId}: appName, releaseType or formId has an unsafe shape`)
		return res.send({ statusCode: 400, data: 'Invalid appName, releaseType or formId' })
	}

	try {
		log.info(`RELEASING Online survey app: ${groupId}/${formId} ${releaseType}`)
		stampForms(groupId, versionAt(new Date()), [formId])
		await execFile('release-online-survey-app', [groupId, formId, releaseType, appName, uploadKey, requireAccessCode])
		res.send({ statusCode: 200, data: 'ok' })
	} catch (error) {
		res.send({ statusCode: 500, data: error })
	}
}

const unreleaseOnlineSurveyApp = async (req, res) => {
	// @TODO Make sure user is member of group.
	const groupId = sanitize(req.params.groupId)
	const formId = sanitize(req.params.formId)
	const releaseType = sanitize(req.params.releaseType)
	try {
		// A directory removal: the containment rule must prove the target is inside the releases tree.
		// `sanitize('..')` returns '' (an empty segment), which would land the delete on the parent.
		if (![releaseType, groupId, formId].every(segment => segment.length > 0)) {
			throw new Error('Invalid release path segment')
		}
		const target = containedPath(RELEASES_DIR, `${releaseType}/online-survey-apps/${groupId}/${formId}`)
		log.info(`UNRELEASING Online survey app: ${target}`)
		await fs.remove(target)
		res.send({ statusCode: 200, data: 'ok' })
	} catch (error) {
		res.send({ statusCode: 500, data: error })
	}
}

const commitFilesToVersionControl = async () => {
	const groups = await GROUPS_DB.allDocs({include_docs:false})
	for (let group of groups.rows) {
		const cwd = `/tangerine/groups/${sanitize(group.id)}`
		for (const args of [['init'], ['add', '-A'], ['commit', '-m', 'auto-commit']]) {
			try {
				await execFile('git', args, { cwd });
			}
			catch (error) {
				// Do nothing. If it failed it's probably because there was nothing to commit.
			}
		}
	}
}

module.exports = {
	commitFilesToVersionControl,
	releaseAPK,
	releaseOnlineSurveyApp,
	releasePWA,
	unreleaseOnlineSurveyApp
}
