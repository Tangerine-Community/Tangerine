#!/usr/bin/env bash
#
# Placeholders only; real values go in the gitignored repo-root config.sh. Never a credential here.
# Two required axes: host (T_INTEGRATION_CONTAINER=true runs the worker) and group (module enabled in its registry).

# Does this host run an integration worker?
T_INTEGRATION_CONTAINER=false

# One container per (pipeline, source database). PROCESS_NAME exists so several can run at once, each
# with its own state.json -- which is how "a checkpoint per (pipeline, source db)" is satisfied by the
# topology instead of by code. CouchDB sequences are per-database and not comparable across them.
T_INTEGRATION_PROCESS_NAME=tangerine-integration

# The SOURCE database, credentialed. Wedge's --url. Override in config.sh.
T_INTEGRATION_SOURCE_URL="http://user:pass@couchdb:5984/group-REPLACE-ME"

# The DESTINATION CouchDB endpoint, credentialed, WITHOUT a database name. Override in config.sh.
T_INTEGRATION_DEST_ENDPOINT="http://user:pass@couchdb:5984"

# The destination (coach) group. The module must be enabled on it.
T_INTEGRATION_DEST_GROUP="group-REPLACE-ME"

# Minutes to add to an epoch timestamp to reach the install's local day. OPEN DECISION in the plan;
# a source row carrying its own `localDate` input ignores this entirely and is preferred.
T_INTEGRATION_TZ_OFFSET_MINUTES=0

# How long a FAILED DELIVERY is retried before it is dead-lettered. An INVALID MESSAGE is never
# retried -- waiting does not give a document a location.
T_INTEGRATION_RETRY_TIMEOUT_MS=60000

# Who the digests are attributed to. `createdBy` is immutable once written (roster-guard), so changing
# this after the first run orphans every existing digest's provenance.
T_INTEGRATION_SERVICE_PROFILE_ID="integration-service-profile"
