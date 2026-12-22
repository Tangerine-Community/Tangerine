# The integration worker -- the credential-holding half of the module, deliberately NOT the Tangerine
# image. ADR-1: a component holding CouchDB admin for two groups does not share a process tree, or an
# image, with the server that answers device requests.
#
# There is no image to publish. `start-container.sh` builds this on the host at start time as
# `$PROCESS_NAME:local`; no registry, no tag skew, no CI step.
#
# BUILD CONTEXT IS THE REPO ROOT. The layout below mirrors the repo exactly so the relative requires
# in `lib/pipeline.js` resolve identically in the container and in the server jest suite -- one path,
# one answer, no build-time rewriting.

FROM node:20.20.2-alpine

# ADR-1 action item 1 is ANSWERED, measured against 1.2.5 in the image itself: the checkpoint key is
# `sequence` in state.json, and `subscribe-worker.js` DOES `await action(change, db)` before it
# persists -- so "ack after the durable write" holds. It also advances the sequence past a change the
# action threw on, which is why dead-lettering is ours to own, and it reads the feed with
# `include_docs: false`, which is why the action fetches each document by id.
#
# Both pins are exact: an unpinned global install floats, which is what the example's `FROM node` and
# bare `npm install -g couchdb-wedge` got wrong.
ARG WEDGE_VERSION=1.2.5
RUN npm install -g couchdb-wedge@${WEDGE_VERSION}

# Pipeline DEFINITIONS are NOT copied -- they live in the server-only `<groupId>-integration` database
# so the authoring UI can write them without a rebuild. Transform CODE and the digest contract are
# copied, so the running worker never depends on the live state of a host checkout: a half-finished
# edit cannot be live in the pipeline with no rebuild boundary.
COPY shared/ /app/shared/
COPY server/src/modules/integration/ /app/server/src/modules/integration/

# The module does not stand alone: `services/install.js` reads documents through the shared
# `util/couch-docs.js`. A require that escapes this module is MODULE_NOT_FOUND at container start,
# and the worker crash-loops -- see `dockerfile.spec.js`, which fails if the graph outgrows these
# COPY lines again.
COPY server/src/util/ /app/server/src/util/

WORKDIR /app

# `state.json` is a CREDENTIAL FILE -- wedge writes the full credentialed url into it. It lives in a
# bind-mounted DIRECTORY (mode 700 on the host), not as a bind-mounted file.
#
# ⛔ The directory is not a style choice. `subscribe-worker.prepare()` copies the command-line options
# into the state file ONLY when reading that file THROWS. Pre-creating `state.json` so Docker has a
# file to bind (otherwise it makes a directory of that name) therefore left the state as the `{}` we
# wrote -- no url, no actionPath, no statePath -- and wedge then exec'd its batch worker with
# `undefined` as the path and crash-looped, reporting only `ERR_INVALID_ARG_TYPE` because its own
# error handler writes an Error object to a stream. Mounting the directory lets wedge create the file
# itself on first run, which is the path where it actually records the options.
ENTRYPOINT wedge subscribe \
  --actionPath /app/server/src/modules/integration/container/action.js \
  --statePath /state/state.json \
  --url $URL
