# Deployment

To update an app that is already installed, see [Update the app](update-app.md).

After you have rendered your forms, it is time to deploy them. A deployment means that you will create a version of the forms to be installed (or updated) on a tablet. Tangerine offers different types of deployment releases available under your group's Deploy tab.

!!! note 
    We use a release to create a new installation and also to create an update for tablets that have the app installed already.

Release Offline (require installation)
APK (Android package file) creates a link with an APK file that can be downloaded and installed on an Android device in offline mode.
Browser (PWA) creates a link to the app to be installed inside the Chrome browser on Window, Linux, or Mac but also on Android Chrome mobile app. The installation requires internet connection, but the application can be used offline once installed
Release Online Survey - deploys a single form to be used by a user in a browser without installation but requires internet connection

<img src="../media/image75.png" width="570">

Upon selecting "Release Offline App", you will see the screen below.

<img src="../media/image76.png" width="570">

Tangerine offers two deployment types, test release and live release:

1.  **Test Release** -- This release option ("release to QA") is
    recommended for testing the instruments. When you make changes and
    updates to the instruments and release your changes as "Test
    Release", tablets that have the "live" version of Tangerine
    installed will NOT receive this update. HOWEVER, any data synced
    from the tablet devices even in a "Test Release" deployment goes
    into the main database (thus mark your tests clearly as "TESTS" to
    facilitate data cleaning.

2.  **Live Release** -- When instruments/forms are final, or instrument
    edits have been tested, use this release option ("release to
    production"). In this case, tablets that are already collecting
    data, or have the group's apk installed, will receive an update
    request when connecting to the Internet the next time. All data
    collected from this release will also be added to the main database.

Tangerine also offers two deployment /installation strategies, Android
installation or web browser installation:

-   **Android Installation**. This is the standard deployment package
    where an actual apk file can be generated on the computer,
    downloaded, and then copied over to a mobile device via a USB cable
    and installed. This method of deployment is suitable in slow network
    environment or when the apk is large.

-   **Web Browser Installation**. This deployment strategy requires an
    Internet connection on the tablet for the Tangerine to be installed.
    Once installed, the app can work again offline. This method is
    suitable in places of good connectivity.

!!! warning 

    When using browser app installation, it is important to keep in mind that the app lives in the browser’s data/cache. If you use incognito mode, the app and data will be removed every time you close the browser. Some people clear their cache for the browser which also results in complete removal of app and data.

    Users using the Browser app installation must always use the same browser in regular mode (not incognito) and never clear the cache. 

    If you are using Browser installation, you should never install the app for more than one group at the same time. If switching groups, the user must sync and then clear the previous app in order to install a new one. If mixing between groups data contamination may occur where the data for one group is uploaded to another.

!!! note
    We recommend thoroughly testing your instruments and its data output before releasing them! To test your instrument, use the Test Release mode.


## Using standard installation

### Android Installation

Creating a deployment release is the last step before your app can be used on a tablet. Go to your group and click Deploy->Release Offline App and click the Generate Live Release under Android installation. On the next screen you can enter some additional information of your deployment. The Version tag is what the tablet user can use to make sure they have updated their tablet (this can be seen under the About page on the tablet)

You can change the default release tag and add some description to it. If your group has the historical APK feature enabled, this information will be visible in the listing of historical releases. I will leave the default date and time as my version tag. Now click Release APK 

**Wait.**

<img src="../media/image77.png" width="570">

The process of building the apk can take a couple of minutes. Please be patient and don't navigate away from the page. Once it has completed you will see a screen like the one below presenting a link for you to download. You can now download this APK file and install it on a tablet. 

<img src="../media/image78.png" width="570">

Using the same steps you can create a Test release. We recommend that you use Test releases only for testing purposes and always install live releases on data collection tablets. This is true even for your assessor's training. Once you install a Live release on the data collector's tablet you will be able to push updates to this tablet.

!!! Warning 
     Every time an instrument/form is changed, added, or deleted from the group, it is necessary to create a release and alert each tablet user to use the "Check for Update" option in order to update their application.

### Web Browser Installation

This deployment strategy creates a link/URL to a "progressive web app"
(PWA) for direct installation from the web to the Android tablet or
smartphone. Click on Web Browser Installation Test Release/Live Release.
**Wait.**

Creating a deployment release is the last step before your app can be used on a tablet. Go to your group and click Deploy->Release Offline App and click the Generate Live Release under Browser installation. On the next screen you can enter some additional information of your deployment. The Version tag is what the tablet user can use to make sure they have updated their tablet (this can be seen under the About page on the tablet)

Note that you should only install 1 application in 1 browser otherwise unexpected conditions may be created. We use the Chrome's Persons option to create a profile for each group that we have in Tangerine. Doing this ensures that your group's data stays isolated, and your app always works. [Learn how to create Chrome Persons here](https://support.google.com/a/users/answer/9310144?hl=en)

You can change the default release tag and add some description to it. If your group has the historical APK feature enabled, this information will be visible in the listing of historical releases. I will leave the default date and time as my version tag. Now click Release PWA

<img src="../media/image79.png" width="570">

The process of building the PWA is very quick. Once it has completed you will see a screen like the one below presenting a link for you to copy. You can use this link and install the Browser Release on a tablet, or inside the Chrome or Edge browsers on any Operating System 

We will discuss how to install the browser release in Browser/PWA Installation topic

<img src="../media/image81.png" width="570">

Using the same steps you can create a Test release. We recommend that you use Test releases only for testing purposes and always install live releases on data collection tablets. This is true even for your assessor's training. Once you install a Live release on the data collector's tablet you will be able to push updates to this tablet.

!!! Warning
    Please keep in mind that the Browser/PWA release requires an internet connection to be installed on a tablet or browser on a computer. The installation must be done correctly for the app to be accessible offline. Refer to our Browser/PWA Installation for more information. 

     Every time an instrument/form is changed, added, or deleted from the group, it is necessary to release the apk/pwa again, but **NO NEW INSTALLATION is necessary** on the tablets. Instead, instruct Tangerine tablet users to connect their tablets, select their profile page (3 vertical white dots on top right of tablet screen).


    This update approach will not only apply any instrument/form edits, new forms, or form deletions, but also any **updates to the Tangerine application** made in the meantime and applied to your group (if any).

### Create an Online Survey Release
Creating a deployment release is the last step before your form can be filled in on a tablet or a computer. Go to your group and click Deploy->Release Online Survey. Here you will see a list of forms that have been publish and those that can be published. On the image below we see that one form is listed under Published Surveys and other forms are under Unpublished Surveys. 

<img src="../media/image801.png" width="570">




To publish a form click the check mark icon beside it on any of the forms under Unpublished Surveys. 

Clicking on this icon brings that form up to the Published Surveys section and you can see the form's name plus some other info and actions on the right hand side. Those are: an icon to unpublished the form, the date of publishing, and the link to this form

Right after you publish a form you will also see a message at the bottom of the screen confirming your action. 

<img src="../media/image802.png" width="570">

 

To unpublish a form, click the icon beside it. This will take the form down to Unpublished forms and the link will no longer be available for this form to be filled in. 

!!! Warning 
    If you have made any changes on your form, you must unpublish it and re-publish it in order for those changes to be visible in the form's link. 

To share your form for data entry, copy the link from the Published Survey listing and send it to your data accessors
Note that the online survey can be opened only on Chrome, Edge, Safari, and later versions of Firefox. 

#### Submitting an online survey

When the respondent presses **Submit**, the survey first uploads the form's photos, videos and audio recordings, and saves the answers only after every file is accepted. While it uploads, **Uploading...** shows at the top of the page. When everything is saved, the respondent sees **Thank you. Your form response has been submitted.**

If the upload or the save fails (for example, the connection drops), a box opens over the form with **Form could not be submitted. Please retry** and a **Retry upload** button. The answers and recordings stay on the page. Pressing **Retry upload** sends only the files the server has not accepted yet, then saves the answers. The respondent can press it as often as needed.

<img src="../media/online-survey-retry-upload.png" width="300">

If a file is larger than the survey allows (photo 10 MB, audio 45 MB, video 260 MB), the survey says **This file was too large and was not saved**, names the question's variable, and saves the rest of the response.

#### Languages in an online survey

The **Language** menu at the top right of the survey switches the language at once, without reloading the page or losing answers. Everything changes: the questions, the buttons of photo, video and audio questions, the **Recording** badge, the messages above, and the Thank you page. English, French and Spanish (Guatemala) have all of these strings. Another language shows the English text for any string its translation file does not have yet.

## Creating Releases Video

<iframe width="560" height="315" src="https://www.youtube.com/embed/I--BSoYm5ic?cc_load_policy=1" title="YouTube video player" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen=""></iframe>

## Using APK Installation
1. Connect the tablet to WiFi (or connect direct to network using a SIM card)

Note: here you can also copy the file from your computer to the tablet using a cable 

2. Download the APK file to your tablet and tap it to install. You can also copy the APK file to the tablet with a cable

Note that here you may get a warning for enabling Unknown Sources. This setting allows you to install an app coming from outside the Play store. Please allow this in your settings. 

The instructions below are generic and they may differ for your version of Android.

3. If you receive the blocked install message like in the image, below click Settings to enable Unknown Sources. Tap the Settings button

<img src="../media/apk1.png" width="300">

Make sure you select the Unknown sources

<img src="../media/apk2.png" width="300">


Click OK to Confirm

<img src="../media/apk3.png" width="300">


To continue with the installation  note all different permission Tangerine needs. We are making user of the GPS location, and contents on device – this one is for data export.

SMS is used only if configured in your forms to send an sms

Taking pictures is also used only when configured in your forms

Click Next

<img src="../media/apk4.png" width="300">


Click Install

<img src="../media/apk5.png" width="300">


Wait for the installation to complete

<img src="../media/apk6.png" width="300">


Now you have the app installed. you can find it in the app drawer or your main screen. 

To open the app click Open

<img src="../media/apk7.png" width="300">

The app is now installed. Each data collector now registers or signs in. More than one user can
share a tablet. What the first screen asks for depends on how the group is set up:

| Group setup | What the user does |
|---|---|
| **Open** group | Registers with the wizard, with or without an access code. |
| **Closed** group | Registers with the wizard; an access code is required. |
| Account created by the administrator (roster import) | Does not register: taps **I already have an account — sign in** and signs in. |
| **Older** group | Registers with one form: username, password and security question. |

See [Registration and login](registration.md) for each screen.

!!! important "Teachers imported with the roster already have an account"
    When your administrator imports teachers with the roster and creates their accounts, each teacher
    already has a username and a first password, and their classes and students are already set up.
    The teacher does not register. On the first screen, tap **I already have an account — sign in**
    (on the login screen: **Already have an account? Sign in on this device →**), sign in with that username and password, and change the password when asked. After the
    first sync, the teacher's classes and students are on the tablet and the teacher can begin
    evaluations. See [Roster](../editor/getting-started-editor/roster.md).

## Using Browser Installation on Tablets

You can only install one Browser app (PWA) on a tablet. Mixing more than one Browser/PWA installations will result in unexpected conditions. Always uninstall the application before you install a new on in PWA mode. Follow this guide to [uninstall the app](https://support.google.com/chrome/answer/9658361?hl=en&co=GENIE.Platform%3DAndroid) and [this one](https://support.google.com/chrome/answer/2392709?co=GENIE.Platform%3DAndroid&oco=1) to clear the Tangerine data. Perform both before installation a new PWA on the same tablet. 

Turn on Wi-Fi. On the tablet open Chrome and navigate to Web install URL generated by Tangerine. Confirm the installation by clicking OK
After confirming the install, you may get a different screen

First option: offering to add the app to home screen or one not offering.
**Click the add to home screen link** - I cannot highlight the importance of this step. If you do not do this step your app will not be installed in an offline mode

<img src="../media/pwaTablet1.png" width="300">

Second option: If you weren’t offered the first option while on that same screen click the dot menu bar and **select Add to home screen.**

<img src="../media/pwaTablet2.png" width="300">


You may be asked to confirm the adding to home screen. Confirm it.

<img src="../media/pwaTablet3.png" width="300">


 After a successful click the link “Click here to proceed”

<img src="../media/pwaTablet4.png" width="300">

If you get the an error screen, please open the Install URL again and try again

Test that the app is offline: Turn off the device Wifi and network (or put it in airplane mode) and click the icon on the drawer/desktop. Never start the app from the URL used for installation. Use only the icon on the tablet.

Confirm that the new version of the application is loading by starting a form while you are not connected to the internet

## See also

- [Install the app](install-app.md)
- [Registration and login](registration.md)
