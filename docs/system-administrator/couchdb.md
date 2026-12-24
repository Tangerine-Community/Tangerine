# CouchDB

## Upgrade
Tangerine runs CouchDB from the pinned image `couchdb:3.3.3` (set in `start.sh`). The CouchDB version changes only when a Tangerine release changes that pin, so running `./start.sh <version>` for a newer release is how CouchDB is upgraded.

## Change password for admin user on CouchDB

```bash
# Shutdown tangerine and couchdb
docker stop tangerine couchdb
# Remove the docker files that cached the password for CouchDB.
rm -r data/couchdb/local.d
# Update the T_COUCHDB_USER_ADMIN_PASS variable.
vim config.sh
# update the cached password in the reporting worker configuration.
vim data/reporting-worker-state.json
# If using the mysql module, update the passwords in each group's mysql state file.
vim data/mysql/state/<groupId>.ini
# start.sh will rebuild the couchdb and tangerine containers which will update the password in all necessary places.
./start.sh <version>
```

If you use NGINX on the same server, create its container again. See [After each start.sh](./tangerine-nginx-ssl.md#after-each-startsh).
