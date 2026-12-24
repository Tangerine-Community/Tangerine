# Configuring Nginx as SSL proxy server for Tangerine

## Two ways to set up SSL

We recommend the manual steps on this page, from [Initial configuration](#initial-configuration) on.

### Alternative: the start-ssl.sh script

!!! warning "Not tested with the current version"
    The script uses the images `jwilder/nginx-proxy` and `jrcs/letsencrypt-nginx-proxy-companion`, which
    are earlier names of these projects. Test it on a test server first.

Issue [#3147](https://github.com/Tangerine-Community/Tangerine/pull/3147) describes the start-ssl.sh script that automates installation of the SSL certificates 
as well as the letsencrypt-nginx-proxy-companion and nginx-proxy containers. The first time it runs it may error out - do a `docker logs -f letsencrypt-nginx-proxy-companion` to see error. If it does, restart the container (`docker restart letsencrypt-nginx-proxy-companion`). 

## Initial configuration

First open config.sh and change the port mapping of Tangerine 
```
T_PORT_MAPPING="-p 8080:80"
```

Rebuild the tangerine  container by running ./start.sh

## Pull nginx docker image and install certbot inside the nginx container

If your container is not called tangerine adjust below. --link is to allow the ngin container to forward to the tangerine one

```
docker pull nginx
docker run -p 80:80 -p 443:443 --link tangerine:tangerine --restart always --name nginx -d nginx
```

Go into the nginx container and execute the below commands

```
docker exec -it nginx bash

apt-get update && apt-get install certbot vim python3-certbot-nginx -y

```

Open the config file

```
vi /etc/nginx/conf.d/default.conf

```
Adjust the server_name to your domain and the size of the client body

```
server_name My.Domain.com;
client_max_body_size 0; 

```

Replace the location directive with the one below:
```
location / {
            # First attempt to serve request as file, then
            # as directory, then fall back to displaying a 404.
            proxy_pass_header  Server;
            proxy_set_header   Host $http_host;
            proxy_redirect     off;
            proxy_set_header   X-Real-IP $remote_addr;
            proxy_set_header   X-Scheme $scheme;
            proxy_set_header X-Forwarded-Host $http_host;
            proxy_set_header X-Forwarded-Proto https;
            proxy_pass         http://tangerine;
        }

```

**Use `$http_host` for `X-Forwarded-Host`, not `$host:$server_port` and not `$host`.** Tangerine compares
this header with the browser's `Origin` and refuses any editor request where they differ, with
`403 {"error":"forbidden_origin"}`. `$http_host` is exactly what the browser asked for, with a port only
when the site is not on the default one, so it always matches. `$host:$server_port` adds `:443`, which
browsers never send. `$host` drops a non-default port such as `:8443`. Neither one survives a Docker port
mapping, because nginx only sees its own side of the mapping.

To check a running site, send a request without signing in. The first command must answer `401`, and
the second must answer `403`:
```
curl -s -o /dev/null -w '%{http_code}\n' -H "Origin: https://My.Domain.com" https://My.Domain.com/api/group-x/couch/group-x/_all_docs
curl -s -o /dev/null -w '%{http_code}\n' -H "Origin: https://evil.example" https://My.Domain.com/api/group-x/couch/group-x/_all_docs
```
Save the file and exit vi

Now execute and follow the promtps for cerbot. It will fail but that's ok
```
certbot --nginx
```
The above will generate the certificate according to My.Domain.com name given. Select options 1. My.Domain.com

Reload the config by running
```
nginx -s reload
```


Exit the nginx container and add some configuration for autmatic updates of certificates
Execute crontab –e and add the line below
        
```
 0 3 * * * docker exec nginx certbot renew --post-hook "service nginx reload"
```

Do not add `-it` to this command. Cron has no terminal, so the command would fail and the certificate would
not be renewed.

To test the renewal, run:

```
docker exec nginx certbot renew --dry-run
```

Save your configured container as an image on your server:
```
docker commit nginx nginx/nginx:configuredNginx
```

## After each start.sh

The nginx container is linked to the tangerine container. `start.sh` creates a new tangerine container, so you must create the nginx container again **every time** you run it, for example in an upgrade. Otherwise the site can stop answering, at once or at the next restart of nginx.

```
# Save the current container. This keeps the renewed certificate.
docker commit nginx nginx/nginx:configuredNginx
# Create the container again.
docker rm -f nginx
docker run -p 80:80 -p 443:443 --link tangerine:tangerine --restart always --name nginx -d nginx/nginx:configuredNginx
```

Do not skip the first command. Certificates are renewed inside the container, so an older image can hold an expired certificate.

## DNS

Point your DNS to the actual server 
