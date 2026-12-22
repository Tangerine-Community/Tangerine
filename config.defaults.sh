#
# Required to change!
#
# You must change the following passwords or else bots will find and hack your site! 
# These settings are only set when you run start.sh of Tangerine. Restarting your docker container will not refresh
# these settings.
#
# Also, changing settings after first start.sh may result in your tablets losing ability to upload, reports unable to generate,
# and many other potential issues depending on the setting. To change settings, you will need to start a new server and install
# tangerine on that new server with the desired settings, then migrate uploaded data to a your new server installation.
#

# Domain name of the Tangerine installation. If doing local development without ngrok, use 127.0.0.1, not localhost.
T_HOST_NAME='example.com'
T_MAINTAINER_EMAIL="do-not-reply@tangerinecentral.org"
# Set to HTTPS for redirecting any requests to https. However you will need to put a reverse proxy with SSL in front.
T_PROTOCOL="http"
# Administrator User for logging into Tangerine -- Do not change the username until after the first login
T_USER1="user1"
T_USER1_PASSWORD="password"
# If using Sync Protocol 1, this is the password tablets will use to authenticate when uploading data.
T_UPLOAD_TOKEN="password"
# The database username and password. Please make this extrememly secure.
T_COUCHDB_USER_ADMIN_NAME="admin"
T_COUCHDB_USER_ADMIN_PASS="password"
# Mysql - Enter container name - usually "mysql" or the ip address or server name for an external service.
T_MYSQL_CONTAINER_NAME="mysql"
T_MYSQL_USER="admin"
T_MYSQL_PASSWORD="password"
T_MYSQL_PHPMYADMIN="FALSE"
# Host port mapping for the MySQL container, written as a whole flag (host:container). Change the host
# side if 3306 is taken on this machine, e.g. "-p 3360:3306". The Tangerine server always reaches
# MySQL on 3306 inside Docker, whatever the host side is.
T_MYSQL_PORT_MAPPING="-p 3306:3306"
# Enter "true" if using a mysql container instead of an external database service such as AWS RDS. This will launch a mysql container.
T_USE_MYSQL_CONTAINER=""

#
# Optional
#

# Available modules: csv, logstash, class, case, sync-protocol-2
# To enable modules, list them like so: 
# T_MODULES="['csv','class','logstash','sync-protocol-2']"
T_MODULES="['csv']"
# The integration worker container (see server/src/modules/integration/TECHNICAL.md). When true, start.sh
# runs the worker and the Modules page lets the destination group enable Integration.
T_INTEGRATION_CONTAINER="false"

# form-sharing module: the one forms library this server connects to (https, no trailing path).
# Groups cannot add or remove a connection; a group manager only enters the group's library key.
T_FORM_SHARING_LIBRARY_URL="https://library.tangerinecentral.org"
# The library's release signing public key. Every form is checked against it before a preview or copy;
# a form signed with any other key is refused.
# The value below is the Tangerine Central library's key, the same key that is built into the server code
# (server/src/modules/form-sharing/routes.js, LIBRARY_SIGNING_KEY); an empty setting also uses that built-in key.
# If the library replaces its signing key (previews and copies fail with SIGNATURE_INVALID), or you use
# another library: copy publicKeyPem from https://<library>/.well-known/tangerine-signing-keys.json,
# paste it here on one line with \n for each line break, then restart the server (./start.sh).
# Nothing is cached elsewhere.
T_FORM_SHARING_LIBRARY_SIGNING_KEY="-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE/sSM1lQTuU+gD9tOsckCcASgkGpB\ngvuDE+3iGnnxayC+vAjN8TmoWHbSgm+JmWdjP65fWgMOseOTw9Dx/1uQQA==\n-----END PUBLIC KEY-----"
# The most one copy may download, in bytes: the form and all its media together. A larger form is
# refused before anything is downloaded. A copy is held in memory until it is written, so this is also
# the memory one copy may take. 367001600 = 350 MB.
T_FORM_SHARING_MAX_COPY_BYTES="367001600"

# Reverse-proxy hop count for correct client IPs (rate limiting). Set to the number of proxies in
# front of Tangerine — "1" for a single nginx/Traefik (the usual deployment). Leave "false" or "0"
# for a bare, proxy-less deployment. Do NOT set "true": X-Forwarded-For is spoofable, so trust a
# specific hop count, not any header.
T_TRUST_PROXY="1"

# Largest single media file a tablet or the editor Media screen may upload, in whole bytes. Leave
# empty for the default, 1 GiB (1073741824). A file of this size or larger is refused with 413.
T_UPLOAD_MAX_BYTES=""

# Rate limiting. All optional — leave a value empty and the server falls back to its own default.
#
# The registration doors (entry-code precheck, personal-code claim, credential issue) share one
# budget, separate from login. A room enrolling together is a single NAT address, and the precheck
# runs while the teacher TYPES her code, so one sign-up is tens of calls, not one. A class of a
# hundred is therefore thousands in the same few minutes. A throttled room clears in five minutes.
T_RATE_LIMIT_REGISTRATION_MAX="5000"
T_RATE_LIMIT_REGISTRATION_WINDOW_MS="300000"
#
# Login and password-reset guessing. Deliberately NOT loosened with the above — these are the
# password-guessing budgets. Defaults: 15 min window, 20 login attempts, 10 reset attempts.
# T_RATE_LIMIT_WINDOW_MS="900000"
# T_RATE_LIMIT_MAX="20"
# T_RATE_LIMIT_RESET_MAX="10"
#
# Roster import/review, budgeted per USER because they are expensive, not guessable.
# T_RATE_LIMIT_ROSTER_WRITE_MAX="90"
# T_RATE_LIMIT_ROSTER_READ_MAX="900"
#
# Form sharing, per USER: browsing and previews (each preview is three calls to the library), and
# copies or key entries (each copy downloads up to T_FORM_SHARING_MAX_COPY_BYTES).
# T_RATE_LIMIT_FORM_SHARING_READ_MAX="300"
# T_RATE_LIMIT_FORM_SHARING_WRITE_MAX="10"
#
# Turns the whole throttle off. For a load test only — never a production deployment.
# T_RATE_LIMIT_DISABLED="false"

# Don't want the default container name of tangerine? Specify that here.
T_CONTAINER_NAME="tangerine"

# If it is a hub instance, use "${T_CONTAINER_NAME}-couchdb" ; otherwise, "couchdb"
T_COUCHDB_CONTAINER_NAME="couchdb"

# Open port to couchdb. Leave empty if this is a hub deployment.
T_COUCHDB_PORT_MAPPING=" -p 5984:5984"

# Open additional ports. You probably don't need to do this.
T_PORT_MAPPING="-p 80:80"

# Control wether or not the limit of reporting output is per group or sidewide. The other option is "group" which will make sure allowance applies to the group level.
T_PAID_MODE="site"

# The number of form responses uploaded that will be marked paid thus end up in the reporting outputs.
T_PAID_ALLOWANCE="unlimited"

# Reporting delay determines how quickly uploads will get processed and show up in reporting outputs such as CSV. Time is in milliseconds and default is 5 minutes.
T_REPORTING_DELAY="300000"

# Number of change docs from the Couchdb changes feed queried by reporting-worker (i.e. use as the limit parameter)
T_LIMIT_NUMBER_OF_CHANGES=200

# Limit processing to certain group dbs. Cache clear and batching reporting outputs will only run on the groups specified below.
# If empty, all groups will be processed.
# The value of the paramter is an array of group names. For example:
# T_ONLY_PROCESS_THESE_GROUPS="['group-1','group-2']"
T_ONLY_PROCESS_THESE_GROUPS=""

# When CSV is generated, this determines how many form responses are held in memory during a batch. The higher the number the more memory this process will take but the faster it will complete. 
T_CSV_BATCH_SIZE=50

# Determines whether only user1 can add and see sitewide users or all admin users can. If false, all admin users can add and see sitewide users.
T_USER1_MANAGED_SERVER_USERS="false"

# On client, prevent users from editing their own profile.
T_HIDE_PROFILE="false"

# Sync Protocol 1 Only: On device registration, after user creates account, will force user to enter 6 character code that references online account.
T_REGISTRATION_REQUIRES_SERVER_USER="false"

# Sync Protocol 1 Only: On client sync, will result in any changes made to a user profile on the server to be downloaded and reflected on the client.
# This setting only works with new groups being created.
T_CENTRALLY_MANAGED_USER_PROFILE="false"

# User Short Code Length: The length of the short code that is used to import data to a device from the user id. Default is 6.
T_USER_SHORT_CODE_LENGTH=6

# Sync Protocol 1 Only: Don't do a GET before a PUT when uploading.
T_UPLOAD_WITHOUT_UPDATING_REV="true"

#
# Improved SP1 (feat/sp1-two-way-sync) — additive, off by default until group opts in.
# See docs/sp1-two-way-sync/DESIGN.md
#
# Device credential lifetimes (Improved mode only). Devices are offline-first, so they do
# NOT use the 1h web-session JWT (T_JWT_EXPIRES_IN, which stays for editor/admin logins).
# Instead a per-user device credential uses a short access token refreshed each sync, plus a
# long refresh token. The refresh lifetime is effectively "how long a locked/lost device
# stays usable offline before it goes dark" — tune to your risk tolerance.
T_DEVICE_ACCESS_TOKEN_EXPIRES_IN="24h"
T_DEVICE_REFRESH_TOKEN_EXPIRES_IN="90d"
# Persistent signing secret for device credentials (Improved mode). MUST be set in production
# and kept stable: this signs the long-lived (90d) device refresh tokens, so changing/losing it
# invalidates every device credential and forces re-authentication. If left empty the server
# persists a generated secret to /tangerine/groups/.device-jwt-secret and warns.
T_DEVICE_JWT_SECRET=""
# Persistent signing secret for WEB SESSIONS (the editor/admin login cookie). Kept SEPARATE from
# T_DEVICE_JWT_SECRET above on purpose — different lifetime, different threat model. Do not reuse
# one value for both.
#
# This used to be generated per process, so every server restart invalidated every operator's
# session cookie. The editor cannot detect that (the cookie is httpOnly, so it trusts its own
# localStorage copy of the identity): it kept rendering Forms/Data, 401'd on the first request,
# and force-logged-out onto a dead screen — on every single deploy.
#
# If left empty the server persists a generated secret to /tangerine/groups/.session-jwt-secret,
# which is bind-mounted from data/groups and so survives a restart AND a rebuild. That is fine for
# development and workable in production. Set it explicitly if you would rather hold the secret in
# config than on the server's disk, or want to rotate it deliberately. Generate one with:
#   openssl rand -base64 64
# CHANGING THIS LOGS EVERY OPERATOR OUT ONCE, as does moving from empty to a set value.
T_SESSION_JWT_SECRET=""
# Device lock behavior. "drainThenLock" (default) lets a locked device complete ONE final
# push-only drain of its unsynced records (and post a one-off lock-screen message to the
# admin) before it is fully cut off — so no local data is lost on lock. "immediate" cuts off
# at once (use for compromised/stolen devices).
T_LOCK_POLICY="drainThenLock"
# Vault-key recovery escrow. When "true" (default), each user's vault key is additionally
# wrapped with a server-held recovery key at the trust event, enabling non-destructive
# backend-approved password reset. Set "false" for deployments that do not want the server
# to hold recoverable key material (password + security-answer wraps still apply).
T_RECOVERY_ESCROW="true"

# Auto Commit will make a commit in every group's content folder at a specified frequency. Changes are only committed if there is a change.
T_AUTO_COMMIT="true"
# How often a commit is made in milliseconds.
T_AUTO_COMMIT_FREQUENCY="60000"

# To populate categories in Class:
#T_CATEGORIES="['one','two','three','four']"

# Wether or not to use legacy parts of the system marked for deprecation. At the moment this is important for older clients that upload to an old route.
T_LEGACY="false"

# Override the docker image version of Tangerine to use. Note you must also check out that version in git.
T_TAG=""

# Enforce Android tablet orientation. Options for T_ORIENTATION are at https://developer.mozilla.org/en-US/docs/Web/Manifest/orientation
T_ORIENTATION="any"

# Set to false if you would like to use the skip-if functionality in editor. You would want to use skip-if as opposed to show-if if your form developers are stashing values in hidden fields.
T_HIDE_SKIP_IF="false"

# In outputs, set cell value to this when something is skipped due to skip logic.
T_REPORTING_MARK_SKIPPED_WITH="SKIPPED"

# In outputs, set cell value to this when something is optional and not answered.
T_REPORTING_MARK_OPTIONAL_NO_ANSWER_WITH=""

# In outputs, set cell value to this when something is disabled or hidden. Set to "ORIGINAL_VALUE" if you want the actual value stored.
T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH="ORIGINAL_VALUE"

# In outputs, set cell value to this when something is undefined. Set to "ORIGINAL_VALUE" if you want the actual value stored.
T_REPORTING_MARK_UNDEFINED_WITH=""

# Set to false if you would not want to archive APKs to Disk when creating a release
T_ARCHIVE_APKS_TO_DISK="true"
# Set to false if you would not want to archive PWAs to Disk when creating a release
T_ARCHIVE_PWAS_TO_DISK="true"


# Custom HTML to place on the login page of the server.
T_CUSTOM_LOGIN_MARKUP=''

# The value to use for issuer parameter when signing JWTs.
T_JWT_ISSUER="Tangerine"
# The validity period for a signed JWT Token - determines how long before a token is conidered invalid. Expressed in seconds or a string describing a time span as defined in https://github.com/zeit/ms
T_JWT_EXPIRES_IN="1h"

# Password Policy
T_PASSWORD_POLICY="^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\*()\-_=+<>,.;:|[\]{}])(?=.{8,})"
T_PASSWORD_RECIPE="Password must contain at least 1 lowercase alphabetical character, at least 1 uppercase alphabetical character,
at least 1 numeric character, at least one special character ( ~ ! @ # $ % ^ & \* ( ) - _ = + < > , . ; : | [ ] { } ),
and must be eight characters or longer"

# Array of origins that are allowed to make requests to this server. Useful if you have an outside browser based app on a different origin that needs to make calls back to this server. See Express Cors Options Origin setting for possible values. https://expressjs.com/en/resources/middleware/cors.html#configuration-options
# Example usage. Note the forward slashes before double quotes are required otherwise bash filters them out and it won't be valid JSON.
# T_CORS_ALLOWED_ORIGINS='[\"http://localhost:8080\"]'
T_CORS_ALLOWED_ORIGINS=''

#
# Development
#

T_NGROK_AUTH_TOKEN=""
T_NGROK_SUBDOMAIN=""

#
# Server limits and internals. Each line below shows the value the server uses when the setting is
# empty or missing, so leaving them as they are changes nothing.
#

# Largest JSON or text request body on ordinary routes.
T_BODY_LIMIT="1mb"
# Largest request body on the routes that take big payloads: device upload, /db, editor file save.
T_BODY_LIMIT_LARGE="1gb"
# Largest size, in bytes, of a device upload after it is unzipped (protects against zip bombs).
T_UPLOAD_INFLATED_LIMIT_BYTES="1073741824"

# Wrong registration-code attempts a device may make before it must wait.
T_CLAIM_ATTEMPT_MAX="3"
# How long, in milliseconds, those wrong attempts are counted (5 minutes).
T_CLAIM_ATTEMPT_WINDOW_MS="300000"
# XLSForm module, per user per 15 minutes: exports, import checks (the review step), and imports.
T_RATE_LIMIT_XLSFORM_READ_MAX="300"
T_RATE_LIMIT_XLSFORM_CHECK_MAX="120"
T_RATE_LIMIT_XLSFORM_WRITE_MAX="10"
# XLSForm import, what one workbook may hold: zip entries, bytes when unpacked (50 MB), unpacked size
# against file size, rows per sheet, characters per cell.
T_XLSFORM_MAX_ENTRIES="1000"
T_XLSFORM_MAX_UNCOMPRESSED="52428800"
T_XLSFORM_MAX_RATIO="100"
T_XLSFORM_MAX_ROWS="5000"
T_XLSFORM_MAX_CELL="10000"

# Minutes one upgrade script may run at server start before it is stopped and logged as failed.
T_UPGRADE_TIMEOUT_MINUTES="15"

# Online survey: media files one IP address may upload per T_RATE_LIMIT_WINDOW_MS (15 minutes).
T_SURVEY_MEDIA_RATE="60"
# Online survey: MB of uploaded media that may wait for a submitted response.
T_SURVEY_MEDIA_PENDING_MAX_MB="2048"

# Master key (base64 of 32 bytes) that encrypts the outbound API keys the server stores. Empty: the
# server creates a key in T_SECRETS_KEY_FILE on first use and keeps it there. Losing the key makes
# every stored outbound API key unreadable. Generate one with: openssl rand -base64 32
T_SECRETS_KEY=""
T_SECRETS_KEY_FILE="/tangerine/groups/.secrets-key"
# Where the server keeps the generated signing secrets when T_SESSION_JWT_SECRET or
# T_DEVICE_JWT_SECRET is empty. /tangerine/groups is data/groups on the host, so they survive a restart.
T_SESSION_JWT_SECRET_FILE="/tangerine/groups/.session-jwt-secret"
T_DEVICE_JWT_SECRET_FILE="/tangerine/groups/.device-jwt-secret"
# Device tokens issued before tokens carried a group are accepted until this date (the end of their
# 90-day refresh period). After it, such a device must register again.
T_DEVICE_GROUPLESS_TOKEN_CUTOFF="2027-02-08T00:00:00Z"

# Documents read per page when the server rebuilds who may see which record (accessUserIds).
T_ROSTER_PAGE_SIZE="1000"
# Most documents that rebuild reads in one group; it stops with an error above this.
T_ROSTER_MAX_DOCS="200000"

# Number of shards CouchDB gives a new group database. Existing databases are not changed.
T_COUCHDB_SHARDS="8"

# MySQL module: when set to any value, a participant row gets the id <documentId>-<participantId>
# instead of the participant id alone. Empty: participant id alone.
T_MYSQL_MULTI_PARTICIPANT_SCHEMA=""
