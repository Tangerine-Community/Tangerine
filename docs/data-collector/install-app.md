# Tangerine app Installation

There are two ways you can install an app on a mobile device:
- Using an APK file
- Using a Browser app (PWA)

!!! warning 

    When using browser app installation, it is important to keep in mind that the app lives in the browser’s data/cache. If you use incognito mode, the <b>app and data will be removed</b> every time you close the browser. Some people clear their cache for the browser which also results in <b>complete removal of app and data.</b>

    Users using the Browser app installation must always <b>use the same browser</b> in regular mode (not incognito) and never clear the cache.

    If you are using Browser installation, you should <b>never install the app for more than one groups</b> at the same time. If switching groups, the user must sync and then clear the previous app to install a new one. If mixing between groups data contamination may occur where the data for one group is uploaded to another.

## Install the app

- **Android app (APK):** see [Using APK installation](deployment.md#using-apk-installation).
- **Browser app (PWA):** see [Using browser installation on tablets](deployment.md#using-browser-installation-on-tablets).

## First start

Open the app link. The app installs itself; this takes a minute or two on the first start.

**On a tablet**, the app shows "Application has been installed. Add to homescreen and then open from
homescreen." Open the Chrome menu (**⋮**) and tap **Add to Home screen**. You may be
asked to confirm adding the app to the home screen. Confirm it. Without this, the app is not fully offline.
Then close Chrome and open the app with its new icon.

<img src="../media/pwa-installed-tablet.png" alt="The message on a tablet: Application has been installed. Add to homescreen and then open from homescreen." width="300">

**On a computer**, the app shows "Application has been installed. Bookmark this page." Bookmark the page
and click **Click here to proceed**.

<img src="../media/pwa-installed.png" alt="The message on a computer: Application has been installed. Bookmark this page." width="300">

Then [register or log in](registration.md).
