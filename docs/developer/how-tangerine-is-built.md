# How Tangerine code is generated

When the develop.sh script is run, the Dockerfile builds tangerine into dist/tangerine-client and copies the built code into builds/apk/www/shell and builds/pwa/release-uuid/app. 

## Building files

When Dockerfile is complete, it runs entrypoint-development.sh and watches for changes, sending its output to the dev directory:

```
./node_modules/.bin/ng build --watch --poll 100 --base-href ./ --output-path ./dev 
```

## Copy files

To make an APK or PWA release use the updated code, copy the `dev` output into `builds/`. The command is in [Local development](local-development.md#refresh-built-code-inside-the-container).

## Potential workflow after updating a lib

In this workflow, you're testing changes to a library such as tangy-form. Make these changes inside the container in the node_modules directory for your library. 

Run `./node_modules/.bin/ng build --base-href ./ --output-path ./dev  ` inside the client dir in the container. It will rebuild all of the libs.

Each `ng build` removes the `dev` directory before building. If a shell sitting in `dev` then lists nothing, change out of the folder and back in.

Next, run the copy command in the "Copy files" section to copy these generated build files to the correct location.

Then release a new APK from the Tangerine UI.

## Tips

`release-apk.sh` shows the steps when building an APK.
