# Installation steps overview

Installation instructions are available in the README file on the GitHub repository. Here we summarize those instructions.

- Prerequisites - docker
- Create a local copy of the code
- Checks out a particular version of the code
- Customizes the installation
- Start both containers and push the configuration to them with the automated script

# Prerequisites 

## Server requirements

Use these values as a starting point. A site with many groups or many uploads needs more.

| | Minimum | Recommended |
|---|---|---|
| Operating system | A supported 64-bit Ubuntu LTS release | The latest Ubuntu LTS release |
| Memory | 4 GiB | 8 GiB or more |
| Disk | 40 GB | 64 GB or more |

One Tangerine image takes about 12 GB. During an upgrade the server holds the old image, the new image and a
backup of the `data` folder at the same time, so plan free space for all three.

You also need a domain name that points to the server, and HTTPS. See [NGINX setup](#nginx-setup) or
[Installing Tangerine on AWS](./install-on-aws.md).

## Open ports

Open only these ports in the firewall of your server or cloud provider:

| Port | Used for | Open to |
|---|---|---|
| 22 | SSH | Only the addresses of your administrators |
| 80 | HTTP, redirected to HTTPS, and certificate renewal | Everyone |
| 443 | HTTPS: the editor and the tablets | Everyone |

Do not open port 5984 (CouchDB) or 3306 (MySQL) to the internet. See [Port Configuration](#port-configuration).

!!! warning "Docker ports bypass ufw"
    A port that Docker publishes can be reached even if `ufw` blocks it. Use the firewall of your cloud
    provider, and limit the port in `config.sh` as well.

## Install Docker

These commands follow the [Docker instructions for Ubuntu](https://docs.docker.com/engine/install/ubuntu/) and
find your Ubuntu version by themselves.

```
# Add Docker's key.
sudo apt update
sudo apt install ca-certificates curl -y
sudo install -m 0755 -d /etc/apt/keyrings
sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
sudo chmod a+r /etc/apt/keyrings/docker.asc

# Add Docker's repository.
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | sudo tee /etc/apt/sources.list.d/docker.list

# Install Docker.
sudo apt update
sudo apt install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin -y

# Check that Docker is running.
sudo systemctl status docker
```

## Limit the Docker logs

Create or modify the file **/etc/docker/daemon.json**
```
vi /etc/docker/daemon.json
```

Paste the following content to limit the log size to 100Mb
```
{ "log-driver": "json-file", "log-opts": 
    { "max-size": "100m", 
    "max-file": "3", 
    "labels": 
    "production_status", 
    "env": "os,customer" } 
}
```
Restart the docker daemon by running:
```
sudo service docker restart
```

# Installation

Get the software.  
```
git clone https://github.com/tangerine-community/tangerine.git
cd tangerine
```
See releases tab on github for versions. Checkout the correct versions that you need. 

```
   git checkout <version>
```
Create config.sh and change all required settings. 
```
cp config.defaults.sh config.sh 
```

Configure the platform - look at the next section for configuration options. Once configured execute the start command.
```
vi config.sh 
```
Start the platform. 
```
   sudo ./start.sh <version>
```

Replace `<version>` with the release tag you checked out, for example `v3.50.3`.

!!! warning "Secure the server before you use it"
    Change every default password and read [Security configuration](./security-configuration.md) for the other settings that protect your data.

# Check that the installation works

1. Check that both containers are running. The list must show `tangerine` and `couchdb` with the status `Up`:

    ```
    sudo docker ps
    ```

2. Check the log for errors:

    ```
    sudo docker logs --tail 50 tangerine
    ```

3. Check that Tangerine answers on the server. The command must print `200`. If you use NGINX, replace `80` with `8080`:

    ```
    curl -s -o /dev/null -w '%{http_code}\n' http://localhost:80/
    ```

4. Set up HTTPS, then open `https://<your domain>` in a browser and log in as `user1`.
5. Create a test group, release its app and install it on one tablet. Fill in a form and sync.
6. Check in **Data** that the record arrived.

If a step fails, see [Troubleshooting](#troubleshooting).

# Config.sh options

### Hostname

**T_HOST_NAME='DOMAIN'**

This makes the site available under this URL. In the AWS Route 53 configuration of Amazons (or in your DNS provider), we  point an A record DNS entry to the server's current IP. Tangerine requires a fully qualified domain name to function properly. This is due to a forced HTTPS connection for updates and app sync. 

### Protocol
We always use a secure connection to ensure that data is encrypted during transmission. For local development we can stick with the http protocol on localhost, but for production environments this must be updated to 

**T_PROTOCOL="https"**

This configuration allows us to ensure secure connections, but it also allows us to use and force an SSL certificate. 

### Usernames and passwords

There are two mandatory usernames and passwords that we must establish. Those are the **T_USER1** and **T_USER1_PASSWORD** which is the primary admin user whose password cannot be updated from the interface. The other user is the database user **T_COUCHDB_USER_ADMIN_NAME** and their password **T_COUCHDB_USER_ADMIN_PASS**. Use strong passwords for both users. 



If we want to change the T_USER1_PASSWORD we can update it directly in the config.sh file and then rebuild the container using the start.sh script. The database administrator password cannot be changed directly. To update the CouchDB password after your site has been setup and start.sh run, you must follow these steps: - [CouchDB Password Update](./couchdb.md)

**T_USER1="user1"** - do not change and leave as user1
**T_USER1_PASSWORD="STRONG_PASS"**
**T_COUCHDB_USER_ADMIN_NAME="admin"** – do not change and leave as admin
**T_COUCHDB_USER_ADMIN_PASS="STRONG_PASS"**

If you are using the MySQL module, you must also set the username and password for this user. [MySQL Setup](./mysql-js.md)
**T_MYSQL_USER="admin"** - make no changes 
**T_MYSQL_PASSWORD="STRONG_PASS"**

### Upload Token
The upload token used in the default sync method is the authentication token that your app uses to send data during sync. 
**T_UPLOAD_TOKEN="RANDOM_STRONG_TOKEN"**

If you update this token after a site has been started, you must also update it in each app-config.json file for each pool that already exists on the server. The app-config configuration is 'uploadToken'

### Default Modules
System modules are listed in `T_MODULES`. By default only `csv` is enabled. Group modules are turned on in the editor. See [Modules](./modules.md) for every module and how to set it up.

The Case module is temporarily not maintained and will be upgraded.

**T_MODULES="['csv']"**

### Container names
Tangerine allows you to name your containers with custom names. We use the default names 
    **T_CONTAINER_NAME="tangerine"**
    **T_COUCHDB_CONTAINER_NAME="couchdb"**

For MySQL we also have
**T_MYSQL_CONTAINER_NAME="mysql"**
**T_MYSQL_USER="admin"**
**T_MYSQL_PASSWORD="STRONG_PASS"**
**T_MYSQL_PHPMYADMIN="FALSE"** – can be TRUE if we want to enable the admin tool

### Port Configuration
There are two configurations for the listening ports. One is for the couch database on port 5984 and the other is for web requests.

**Web requests.** With NGINX on the same server, Tangerine must use port 8080, because NGINX uses port 80. Do not open port 8080 in the firewall. Without NGINX, for example behind a load balancer, use port 80.

**T_PORT_MAPPING="-p 8080:80"** - if using NGINX 
**T_PORT_MAPPING="-p 80:80"** - not using NGINX

**CouchDB.** The default value opens port 5984 on all network addresses of the server. Tangerine does not need this port on the server, because the two containers are connected directly. Use one of these values:

**T_COUCHDB_PORT_MAPPING=""** - the port is closed
**T_COUCHDB_PORT_MAPPING="-p 127.0.0.1:5984:5984"** - the port can be reached only from the server itself

With the second value you can open the CouchDB interface from your computer through SSH. Run this command on your computer, then open `http://localhost:5984/_utils/`:
```
ssh -L 5984:localhost:5984 ubuntu@<your server>
```

If you replicate the database to another server, that server must reach the port. Allow only its address in the firewall.

If you use the MySQL container, limit its port in the same way: **T_MYSQL_PORT_MAPPING="-p 127.0.0.1:3306:3306"**

### CSV Generation Settings
We use the default settings for CSV generation, where the delay in csv database creation a maximum of 300000 milliseconds (5 min). The other option available to us is batch size for csv processing. This setting allows us to modify the number of records that will be fragmented during csv generation. If the data volumes number in the thousands, you may want to increase them from 50 to 500.
**T_REPORTING_DELAY="300000"**
**T_CSV_BATCH_SIZE=50**

Below are other settings related to CSV generation. We can hide hidden values from forms and show them as a default value in the csv. The default setting for this is 999. We have changed it to ORIGINAL_VALUE which means that hidden entries in the form will be included in the csv files
**T_REPORTING_MARK_DISABLED_OR_HIDDEN_WITH="ORIGINAL_VALUE"**

All skipped entries can be mapped to a certain value. The default settings here are maintained. 
**T_REPORTING_MARK_SKIPPED_WITH="SKIPPED"**
In some cases when a form has been changed while it was in production, we will have certain variables that do not exist in all rows of the form. The default setting here is UNDEFINED. To keep the csv file simpler, we changed it to an empty string. 
**T_REPORTING_MARK_UNDEFINED_WITH=""**

If you are modifying any of the above settings on a live site, your changes will be reflected only if you run start.sh after modifying the configuration file and clearing the report cache by running 
```
docker exec tangerine reporting-cache-clear
```

### Hide the Skip-if
The default setting is true, and we've changed it to false. This option displays the Skip If setting for each entry in the Editor's backend interface. If set to true, we hide the skip if entry and only show the show-if.
**T_HIDE_SKIP_IF="false"**

### Historical APK and browser versions. 
Tangerine allows you to keep a historical list and links of APK files with build notes and tags. This can be very useful in an environment where forms are updated frequently. The default setting for both options is true. APK files can fill up disk space very quickly, therefore, we have set both below to false. If set to false, the historical list and links from the Version tab of the backend editor interface are also removed. 
    **T_ARCHIVE_APKS_TO_DISK="false"**
    **T_ARCHIVE_PWAS_TO_DISK="false"**

### Automatic historical form versions
Every time you update a form; Tangerine uses git to store this change in the file system. The first setting tells Tangerine to commit form changes automatically, and the second option indicates how often a commit is made (in milliseconds). When you create a release, we also create a git tag in the form repository. Note that we don't show this on the interface but you can use the command line to find older versions of the forms.

**T_AUTO_COMMIT="true"**
**T_AUTO_COMMIT_FREQUENCY="60000"**

**All other settings remain unchanged on a generic site setup**

All settings are documented within the file and placed here for consistency. 

Control whether the report output limit is per group or sideways. The other option is "group," which will make sure that the assignment is applied at the group level.
**T_PAID_MODE="site"**

The number of uploaded form responses that will be marked as paid, therefore ending up in the report outputs.
**T_PAID_ALLOWANCE="unlimited"**
**T_USER1_MANAGED_SERVER_USERS="false"**

In the client, prevent users from editing their own profile.
**T_HIDE_PROFILE="false"**

Sync Protocol 1 Only: On device registration, after the user creates the account, it will force the user to enter a 6-character code that references the online account. We set this on per group bases so that other groups not requiring this setting can be created.
**T_REGISTRATION_REQUIRES_SERVER_USER="false"**

Synchronization Protocol 1 Only: In client synchronization, it will result in any changes made to a user profile on the server being downloaded and reflected on the client.
This setting only works with new groups that are being created.
**T_CENTRALLY_MANAGED_USER_PROFILE="false"**

To fill in categories in Class, uncomment and edit this line. It is off by default.
**#T_CATEGORIES="['one','two','three','four']"**

Whether or not to use legacy parts of the system marked for obsolescence. At the moment, this is important for older customers loading on an older route.
**T_LEGACY="false"**

Override the Tangerine docker image version to use. Note that you should also check that version in git.
**T_TAG=""**

Apply Android tablet orientation. The options for T_ORIENTATION are in https://developer.mozilla.org/en-US/docs/Web/Manifest/orientation
**T_ORIENTATION="any"**

**T_CUSTOM_LOGIN_MARKUP=''** – we can include some mark up to show branding or some message to the user when they go to login to the site.

The value that will be used for the issuer parameter when signing JWT.
**T_JWT_ISSUER="Tangerine"**

The validity period of a signed JWT token: Determines how long before a token is considered invalid. Expressed in seconds or in a string that describes a time interval as defined in https://github.com/zeit/ms
**T_JWT_EXPIRES_IN="1h"**

Password Policy. The default is a regular expression. It needs a lowercase letter, an uppercase letter, a number, a special character and at least eight characters. `T_PASSWORD_RECIPE` is the message users see when a password fails. See [Security configuration](./security-configuration.md).

**T_PASSWORD_POLICY="^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\*()\-_=+<>,.;:|[\]{}])(?=.{8,})"**

**T_PASSWORD_RECIPE="Password must contain at least 1 lowercase alphabetical character, at least 1 uppercase alphabetical character, at least 1 numeric character, at least one special character ( ~ ! @ # $ % ^ & \* ( ) - _ = + < > , . ; : | [ ] { } ), and must be eight characters or longer"**

Array of sources that can make requests to this server. Useful if you have an external browser-based application on a different origin that needs to make calls to this server. See the Express CORs options source settings for possible values. https://expressjs.com/en/resources/middleware/cors.html#configuration-options
Example of use. Note that forward slashes are required before double quotes, otherwise bash filters them out and it won't be a valid JSON. T_CORS_ALLOWED_ORIGINS='[\"http://localhost:8080\"]'
**T_CORS_ALLOWED_ORIGINS=''**

# Cron setup

To make sure that Tangerine and the server it is installed on operate correctly, add the lines below to the crontab of the root user (`sudo crontab -e`). They restart the containers once a day and keep the server up to date.
```
# Clear CSV download folder. Only remove files older then 30 days. 
0 5 * * * find /home/ubuntu/tangerine/data/csv/* -type f -name '*' -mtime +30 -exec rm {} \;
0 1 * * SAT sudo apt-get update && sudo apt-get upgrade -y && sudo apt-get autoremove -y && sudo reboot 
0 4 * * * docker restart couchdb && docker restart tangerine
@reboot docker start couchdb && sleep 10 && docker start tangerine
```

If you are using nginx you have to use the below version of the cron setup
```
# Clear CSV download folder. Only remove files older then 30 days. 
0 5 * * * find /home/ubuntu/tangerine/data/csv/* -type f -name '*' -mtime +30 -exec rm {} \;
0 1 * * SAT sudo apt-get update && sudo apt-get upgrade -y && sudo apt-get autoremove -y && sudo reboot
0 4 * * * docker restart couchdb && docker restart tangerine && docker restart nginx
@reboot docker start couchdb && sleep 10 && docker start tangerine && docker start nginx
# update nginx cert
0 3 * * * docker exec nginx certbot renew --post-hook "service nginx reload"
```

# Installation folder
The installation folder is the one where you checkout the code and executed ./start.sh script. Generally, this is /home/ubuntu/tangerine

In this folder you have:
- The config.sh file
- All the Tangerine source code
- The data folder – where all data used by Tangerine is saved
   - Archives
    - Client
    - Couchdb - where the database is
     - Groups - where all groups are
- The default content sets in content-sets

# NGINX setup

NGINX is a proxy that can be used to intercept all traffic and also to serve the security certificates for Tangerine and other applications. 
What we have to do:
- Ask to listen on ports 80 and 443
- to redirect traffic for our site from port 80 to port 8080 on the tangerine container.
- to redirect all insecure traffic to 443
- Serve our lets encrypt certificate
- Other configurations

For detailed NGINX setup to to [Configuring Nginx as SSL proxy server for Tangerine](./tangerine-nginx-ssl.md) 

# Tangerine upgrades

For specific upgrade instructions follow each release documentation. Generic instructions are available here: [Server Upgrade Instructions](./upgrade-instructions.md) 

# Maintenance and helper scripts

Take a moment to explore the info command inside your tangerine container. Some useful scripts are:

**create-group** – creates a test group with some content set

**reporting-cache-clear** – used to reset and restart the reporting service. This service builds the csv and logstash databases

**release-apk** and **release-pwa** – releases a group’s apk or pwa version

**import-archives** – imports all archives from the archive folder. Files exported from a tablet can be placed in this folder to be imported into a particular group. See [Import the files on the server](../data-collector/backups.md#import-the-files-on-the-server).

**move-photos-to-files** – moves photos that older versions saved inside responses to files in the group’s `client-uploads` folder. Without `--apply` it only counts them. Back up the database and `data/groups` first. The steps are in the v3.50.4 part of `CHANGELOG.md`

Other scripts used for maintenance testing and update are available from the info command.

# Backup Strategies

What needs to be backed up?

- The database folder
- the groups folder - The digitized/rendered tools (`data/groups`).
- Config.sh file

The `data/groups` folder also holds three secret files. They are hidden files (their names start with a dot):

- `.secrets-key` - encrypts the outbound API keys the server stores. Without it those keys cannot be read.
- `.session-jwt-secret` - signs editor and admin login sessions.
- `.device-jwt-secret` - signs device credentials. Losing it forces every device to register again.

Back them up with the rest of `data/groups`, and keep that backup private. These files exist when the matching `T_` setting is empty (see [Security configuration](./security-configuration.md)).

You do not need to back up the containers. `start.sh` creates them again, and they do not hold your data.

Make a backup **at least once a day** and keep a copy on another server.

## Daily backup

This script saves the `data` folder and `config.sh` in one file and keeps the last 7 days. It leaves out the generated CSV files. You do not need to stop Tangerine: CouchDB allows [copies of its files while it runs](https://docs.couchdb.org/en/stable/maintenance/backups.html). Records that arrive during the backup may be only in the next one.

Create the file `/usr/local/bin/tangerine-backup.sh`. Adjust the two folders at the top:

```bash
#!/bin/bash
TANGERINE=/home/ubuntu/tangerine
BACKUPS=/home/ubuntu/tangerine-backups

mkdir -p "$BACKUPS" && chmod 700 "$BACKUPS" && cd "$TANGERINE" || exit 1
FILE="$BACKUPS/tangerine-$(date +%F).tar.gz"
tar --exclude=data/csv --warning=no-file-changed -czf "$FILE.part" data config.sh
# tar ends with 1 when a file changed during the copy. Only 2 and higher are errors.
if [ $? -gt 1 ]; then
  echo "Tangerine backup failed" >&2
  exit 1
fi
mv "$FILE.part" "$FILE"
# Remove backups older than 7 days.
find "$BACKUPS" -name 'tangerine-*.tar.gz' -mtime +7 -delete
```

Make it executable and run it once:
```
sudo chmod 700 /usr/local/bin/tangerine-backup.sh
sudo /usr/local/bin/tangerine-backup.sh
sudo ls -lh /home/ubuntu/tangerine-backups
```

Then add it to the crontab of the root user (`sudo crontab -e`), to run every night at 2:00:
```
0 2 * * * /usr/local/bin/tangerine-backup.sh
```

Copy the backups to another server or to cloud storage, for example with `rsync`. The backup contains personal data and passwords, so keep it private. Check the free disk space from time to time.

## Other ways to back up

- **Server image:** create a copy of the whole server at your cloud provider, which you can restore on demand.
- **Database replication:** copy the database continuously to another CouchDB. See the [CouchDB replication guide](https://docs.couchdb.org/en/stable/replication/intro.html). Replication does not copy `data/groups` or `config.sh`, and a record that is deleted by mistake is also deleted in the copy.

**Test your backup.** Restore it on a test server at least once, and again after a major upgrade.

# Recovery

Use the **same version** of Tangerine as in the backup.

1. On the new server, [install Docker](#install-docker).
2. Get the code and check out the version:

    ```
    git clone https://github.com/tangerine-community/tangerine.git
    cd tangerine
    git checkout <version>
    ```

3. Extract the backup in this folder. It restores `data` and `config.sh`:

    ```
    sudo tar -xzpf /path/to/tangerine-<date>.tar.gz
    ```

4. If the domain name changes, update `T_HOST_NAME` in `config.sh`.
5. Start Tangerine:

    ```
    sudo ./start.sh <version>
    ```

6. Set up NGINX and the certificate again, or point your load balancer to the new server.
7. Follow [Check that the installation works](#check-that-the-installation-works). Check that you see your groups and their data.
8. Compare the number of records with the old site, if it is still available.

On a test server, change `T_HOST_NAME` and do not let real tablets sync with it.

# Troubleshooting

| Problem | What to check |
|---|---|
| The site does not answer | Run `sudo docker ps -a`. If a container is not `Up`, read its log with `sudo docker logs --tail 100 <container>`. During the first start after an upgrade, the site answers only when the upgrade scripts finish. |
| The site does not answer after you ran `start.sh` | If you use NGINX, create its container again. See [After each start.sh](./tangerine-nginx-ssl.md#after-each-startsh). |
| `start.sh` says that a port is already in use | Another program uses port 80, 443 or 8080. Find it with `sudo ss -ltnp`. |
| The disk is full | See what takes the space with `df -h` and `sudo docker system df`. Remove old Tangerine images with `sudo docker rmi tangerine/tangerine:<old version>`, and old backups. |
| The certificate expired | Run `sudo docker exec nginx certbot renew` and read the message. The domain must point to the server and port 80 must be open. |
| The editor shows `forbidden_origin` | The proxy sends the wrong address. Check `X-Forwarded-Host` in [the NGINX configuration](./tangerine-nginx-ssl.md). |
| A changed setting has no effect | Run `sudo ./start.sh <version>` again. A restart of the container does not read `config.sh`. |
| An upgrade script failed | See [Upgrades](./upgrades.md#retry-a-failed-script). |

If you cannot solve the problem, write to support@tangerinehelp.zendesk.com. Include your version and the last lines of the log. Remove passwords and personal data first.
