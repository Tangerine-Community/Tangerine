#!/usr/bin/env node
const fs = require('fs-extra')
const { writeFormsList } = require('../forms/forms-list.js')
const groupsList = require('/tangerine/server/src/groups-list.js')
const util = require('util');
const exec = util.promisify(require('child_process').exec)

if (process.argv[2] === '--help') {
  console.log('Usage:')
  console.log('Update about page ')
  process.exit()
}

async function go() {
  const groupNames = await groupsList()
  for (let groupName of groupNames) {
    await exec(`cp -R /tangerine/content-sets/default/client/about /tangerine/groups/${groupName}/client/`);

    console.log(`Upgrading group ${groupName}`)
    let forms = await fs.readJson(`/tangerine/client/content/groups/${groupName}/forms.json`)
    try {
      forms = [
        ...!forms.find(form => form.id === 'about')
          ? [
              {
                id: 'about',
                title: 'About',
                listed: false,
        archived: true,	
                src: './assets/about/form.html',
              }
            ]
          : [],
        ...forms
      ]
      writeFormsList(`/tangerine/client/content/groups/${groupName}/forms.json`, forms)

    } catch (e) {
      console.log(`Failed to update forms.json for group ${groupName}`)
      console.log(forms)
    }
  }


}
go()