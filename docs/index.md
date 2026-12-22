---
title: Home
---
<style>
.card-container {
    display: flex;
    flex-wrap: wrap; /* Allow cards to wrap to the next line */
    gap: 10px; /* Add space between cards */
}

.card {
    border: 1px solid #ccc;
    border-radius: 8px;
    padding: 15px;
    box-shadow: 2px 2px 5px rgba(0, 0, 0, 0.1);
    background-color: #f9f9f9;
    width: calc(95% - 10px); /* Adjust width to account for the gap */
    margin-bottom: 10px; /* Space between rows */
}
.full {
    border: 1px solid #ccc;
    border-radius: 8px;
    padding: 15px;
    box-shadow: 2px 2px 5px rgba(0, 0, 0, 0.1);
    background-color: #f9f9f9;
    width: calc(100vh - 10px); /* Adjust width to account for the gap */
    margin-bottom: 10px; /* Space between rows */
}

.card h3, .full h3 {
      margin-top: 0;
      color: #333;
    }

    .card p, .full  p {
      line-height: 1.5;
      color: #555;
    }

    .card a, .full  a {
      display: inline-block;
      margin-top: 10px;
      padding: 8px 12px;
      background-color: #007bff;
      color: white;
      text-decoration: none;
      border-radius: 5px;
    }

       .full  a.link {
      display: inline-block;
      margin-top: 0;
      padding: 0;
      background-color: unset;
      color: blue;
      text-decoration: none;
      border-radius: 0px;
    }

    @media (min-width: 768px) {
    .card {
        /* Calculate width for two columns with a gap */
        width: calc(45% - 10px); /* (100% - gap) / 2 */
    }
}
</style>

# Getting started with Tangerine

<div class="card-container">
  <div class="card">
    <h3>Quick Start Guide</h3>
    <p>End user documentation</p>
    <a href="./editor">Learn More</a>
  </div>
  <div class="card">
    <h3>Get Involved </h3>
    <p>Developer documentation</p>
    <a href="./get-involved">Learn More</a>
  </div>
    <div class="card">
    <h3>Product Suite </h3>
    <p>Select from pre-build tested products</p>
    <a href="./product-suite/">Learn More</a>
  </div>
  <div class="card">
    <h3>Learn</h3>
    <p>Access the Tangerine Academy</p>
    <a href="https://moodle.tangerinecentral.org/course/index.php?categoryid=14">Learn More</a>
  </div>
</div>

## Hosting

<div class="card-container">
  <div class="card">
    <h3>Sign up for Hosted Service</h3>
    <p>Sign up for a hosted plan with Tangerine Subscription</p>
    <a href="https://www.tangerinecentral.org/pricing">Learn More</a>
  </div>
  <div class="card">
    <h3>Setup your own Platform</h3>
    <p>Guide for setting up your site locally, on-prem or through a cloud service provider</p>
    <a href="./system-administrator/installation">Learn More</a>
  </div>
</div>

## Key Features

<div class="card-container">
  <div class="full">
    <h3>Form Building</h3>
    <ul>
      <li><a class='link' href="./editor/getting-started-editor/create-new-form/">Flexible form building</a>: build forms in the browser, with sections and a preview</li>
      <li><a class='link' href="./editor/getting-started-editor/input-types/">More than 30 question types</a>: text, numbers, dates, lists, ranking, signature, consent, QR codes and more</li>
      <li><a class='link' href="./editor/getting-started-editor/input-types/#timed-grid">Timed and untimed grids</a>: for EGRA and EGMA reading and math tasks</li>
      <li><a class='link' href="./editor/getting-started-editor/input-types/#media">Photo, video and audio</a>: record more than typed answers</li>
      <li><a class='link' href="./editor/getting-started-editor/input-types/#location-group">GPS and location lists</a>: record where the tablet is, or choose a school from your own list</li>
      <li><a class='link' href="./editor/getting-started-editor/input-types/#repeatable-html-group">Repeatable groups</a>: ask the same questions for each household member</li>
      <li><a class='link' href="./editor/getting-started-editor/shared-forms/">Form Library</a>: copy a ready-made form into your group</li>
      <li><a class='link' href="./editor/getting-started-editor/xlsform-interoperability/">XLSForm import and export</a>: move forms to and from Excel workbooks</li>
      <li><a class='link' href="./editor/getting-started-editor/edit-form/#cycle-sequences">Section order by turns</a>: for example, half the children start with EGRA and half with EGMA</li>
    </ul>
  </div>
  <div class="full">
    <h3>Data Collection</h3>
    <ul>
      <li><a class='link' href="./data-collector/data-collector/">Offline data collection</a>: collect on Android tablets or in a web browser, and sync later</li>
      <li><a class='link' href="./data-collector/deployment/#create-an-online-survey-release">Online surveys</a>: share a link; no app to install</li>
      <li><a class='link' href="./data-collector/data-collector/#find-your-forms">Find your forms on the tablet</a>: see what is complete, pending or synced, grouped by location</li>
      <li><a class='link' href="./data-collector/data-collector/#reports">Reports on the tablet</a>: charts of the forms collected on that tablet</li>
      <li><a class='link' href="./data-collector/update-app/">App updates</a>: send new forms to tablets that are already in the field</li>
      <li><a class='link' href="./editor/getting-started-editor/sync-configuration/#form-sync">Flexible syncing</a>: choose the records each tablet downloads, <a class='link' href="./editor/getting-started-editor/sync-configuration/#a-users-sync-scope">by user or by location</a>, or <a class='link' href="./editor/getting-started-editor/roster/#what-each-person-downloads">by assignment</a></li>
    </ul>
  </div>
  <div class="full">
    <h3>Data Quality</h3>
    <ul>
      <li><a class='link' href="./editor/getting-started-editor/validation/">Validation</a>: errors, warnings, ranges and formats</li>
      <li><a class='link' href="./editor/getting-started-editor/skip-logic/">Skip logic</a>: show only the questions that apply</li>
      <li><a class='link' href="./editor/getting-started-editor/calculated-inputs/">Calculated inputs</a>: totals and scores that the form works out</li>
      <li><a class='link' href="./editor/getting-started-editor/edit-form/#advanced-settings">Response times</a>: record when each question was answered</li>
    </ul>
  </div>
  <div class="full">
    <h3>Data Access &amp; Analysis</h3>
    <ul>
      <li><a class='link' href="./editor/getting-started-editor/downloading-your-data/">CSV downloads</a>: download the data of your forms as spreadsheets</li>
      <li><a class='link' href="./editor/getting-started-editor/downloading-your-data/#the-data-dashboard">Data Dashboard</a>: charts of the uploaded records</li>
      <li><a class='link' href="./system-administrator/modules/#mysql-export">MySQL export</a>: connect your own reporting tools</li>
      <li><a class='link' href="./editor/advanced-form-programming/custom-dashboard/">Custom dashboards</a>: show data from several forms in one view</li>
    </ul>
  </div>
  <div class="full">
    <h3>Teaching &amp; Coaching</h3>
    <ul>
      <li><a class='link' href="./teach/user-guide/">Tangerine:Teach</a>: classes, assessments, attendance, behavior and scores for teachers</li>
      <li><a class='link' href="./teach/user-guide/#student-grouping-and-feedback">Student grouping and feedback</a>: group children by result and see what to do next</li>
      <li><a class='link' href="./coach/user-guide/">Tangerine:Coach</a>: classroom observations with feedback for each teacher</li>
      <li><a class='link' href="./editor/getting-started-editor/roster/">Roster import</a>: load schools, teachers, students and classes from a spreadsheet</li>
    </ul>
  </div>
  <div class="full">
    <h3>Users, Devices &amp; Security</h3>
    <ul>
      <li><a class='link' href="./editor/getting-started-editor/user-management/">Users and roles</a>: give each person only the access they need</li>
      <li><a class='link' href="./editor/getting-started-editor/improved-devices/">Device management</a>: approve users, and lock or block them</li>
      <li><a class='link' href="./editor/getting-started-editor/sync-configuration/">Sync settings</a>: choose what tablets upload and download</li>
      <li><a class='link' href="./editor/getting-started-editor/sync-configuration/#generic-qr-and-personal-qr-codes">QR code registration</a>: choose who may register, with group or personal codes</li>
      <li><a class='link' href="./editor/getting-started-editor/downloading-your-data/#exclude-pii">Exports without personal data</a>: leave PII out of the file</li>
      <li><a class='link' href="./data-security/">Data privacy and security</a>: how data is protected and who owns it</li>
    </ul>
  </div>
  <div class="full">
    <h3>Languages &amp; Customization</h3>
    <ul>
      <li><a class='link' href="./editor/advanced-form-programming/translations/">Multilingual support</a>: translate the app and your forms</li>
      <li><a class='link' href="./editor/getting-started-editor/app-settings/">App settings</a>: change the language, login screen and more without editing files</li>
      <li><a class='link' href="./editor/getting-started-editor/modules/">Modules</a>: turn extra features on or off</li>
      <li><a class='link' href="./editor/advanced-form-programming/custom-apps/">Custom apps</a>: give the app your own design</li>
      <li><a class='link' href="./editor/advanced-form-programming/custom-scripts/">Custom scripting</a>: add your own code</li>
      <li><a class='link' href="./editor/advanced-form-programming/content-sets/">Content sets</a>: start new groups with ready content</li>
    </ul>
  </div>
  <div class="full">
    <h3>Why Tangerine</h3>
    <ul>
      <li><a class='link' href="https://github.com/Tangerine-Community/Tangerine">Free and open source</a></li>
      <li>In use since 2012</li>
      <li>Hundreds of data collections</li>
      <li><a class='link' href="./system-administrator/installation/">Host it yourself</a>: on your own server or with a cloud provider</li>
      <li><a class='link' href="https://www.tangerinecentral.org/pricing">Hosted service</a>: let Tangerine Central run it for you</li>
      <li><a class='link' href="./product-suite/">Product Suite</a>: ready-made products for different uses</li>
    </ul>
  </div>
</div>


## How it works

In Tangerine, the workflow is comprised of 4 steps:

1.  Design your data collection forms in your favorite editor (Word, Excel, etc)
2.  Digitize your forms and  create an app for deployment, 
3.  Install the app onto the device, conduct your data collection and upload your form results from the tablet
4.  Access your data on the backend by exporting a CSV file

![How it works](how-it-works.png)


## How to Contribute Documentation

[Contribute Documentation](CONTRIBUTING.md)

