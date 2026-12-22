/**
 * The tangy-form markup for the Devices page's "Edit device" and "Generate devices" dialogs.
 *
 * Pure (no Angular, no DOM). Supplied values go through escapeHtml; the location level list in the
 * eval'd on-change attribute goes in as a JSON literal, never spliced into a quoted JS string.
 */
import { escapeHtml } from '../../shared/html-escape';
import { translateWith } from '../../shared/editor-language';

// Same as shared/_services/translation-marker, but reads globalThis so this module stays pure (a server jest spec imports it).
const _TRANSLATE = (str: string) => translateWith((globalThis as any).translation, str)

export const MAX_SYNC_LOCATIONS = 20

const template__calculateDownSyncSizeFunction = () => `
  window.calculateDownSyncSize = async function() {
    const locationIds = Object.keys(inputs).reduce((locationIds, variableName) => {
      return inputs[variableName].tagName === 'TANGY-LOCATION' &&
        variableName.includes('sync_location') &&
        inputs[variableName].value &&
        inputs[variableName].value.length > 0
          ? [...locationIds, inputs[variableName].value[inputs[variableName].value.length - 1].value]
          : locationIds
    }, [])
    let totalNumberOfDownSyncDocs = 0
    for (let locationId of locationIds) {
      const numberOfDownSyncDocsForLocation = parseInt(await (await fetch('downSyncDocCountByLocationId/' + locationId)).text())
      totalNumberOfDownSyncDocs += numberOfDownSyncDocsForLocation
    }
    window.appDialog.alert(${escapeHtml(JSON.stringify(_TRANSLATE('Estimated total number of docs to sync down is')))} + ' ' + totalNumberOfDownSyncDocs.toString() + '.')
  }
`

const template__calculateDownSyncSizeButton = () => `
  <paper-button onclick="window.calculateDownSyncSize()" style="background: #f26f10; color: #FFF">${escapeHtml(_TRANSLATE('Calculate down-sync size'))}</paper-button>
`

const onChangeScript = (locationsLevels: string[], syncLocations: any[]) => escapeHtml(`
  const locationsLevels = ${JSON.stringify(locationsLevels)}
  ${syncLocations.map((syncLocation, i) => `
    if (getValue('sync_location__show_levels__${i}')) {
      inputs.sync_location__${i}.setAttribute('show-levels', locationsLevels.slice(0, locationsLevels.indexOf(getValue('sync_location__show_levels__${i}'))+1).join(','))
    }
  `).join('')}
`)

const syncLocationInputs = (locationsLevels: string[], syncLocations: any[], disableIfNotReconfiguring: boolean) => {
  const disableIf = disableIfNotReconfiguring ? `disable-if="!getValue('reconfigure_sync')"` : ''
  return syncLocations.map((syncLocation, i) => `
    <tangy-box
      name="sync_location__title__${i}"
      ${disableIf}
      show-if="parseInt(getValue('number_of_sync_locations'))-1 >= ${i}"
    >
      <h2 style="padding: 0px; margin: 0px;">${escapeHtml(_TRANSLATE('Sync Location'))} ${i+1}</h2>
    </tangy-box>
    <tangy-radio-buttons
      label="${escapeHtml(_TRANSLATE('Sync device to location at which level?'))}"
      name="sync_location__show_levels__${i}"
      ${disableIf}
      show-if="parseInt(getValue('number_of_sync_locations'))-1 >= ${i}"
      ${syncLocation && syncLocation.showLevels ? `
        value='${escapeHtml(
          JSON.stringify(
            locationsLevels.map(level => {
              return {
                name: level,
                value: level === syncLocation.showLevels.slice(-1)[0] ? 'on' : ''
              }
            })
          )
        )}'
      ` : ''}
    >
      ${locationsLevels.map(level => `
        <option value="${escapeHtml(level)}">${escapeHtml(level)}</option>
      `).join('')}
    </tangy-radio-buttons>
    <tangy-location
      ${disableIf}
      name="sync_location__${i}"
      show-if="parseInt(getValue('number_of_sync_locations'))-1 >= ${i}"
      label="${escapeHtml(_TRANSLATE('Sync device to which location?'))}"
      ${syncLocation && syncLocation.value ? `
        show-levels='${escapeHtml(syncLocation.showLevels.join(','))}'
        value='${escapeHtml(JSON.stringify(syncLocation.value))}'
      ` : ''}
    >
    </tangy-location>
  `).join('')
}

const numberOfSyncLocationOptions = (syncLocations: any[]) => syncLocations.map((syncLocation, i) => `
  <option value=${i+1}>${i+1}</option>
`).join('')

const dialogStyle = `
  <style>
    .device-settings-list {
      vertical-align: top;
      font-size: larger;
      font-weight: bold ;
    }
    .device-settings-list-element {
      vertical-align: top;
      padding-top: 40px;
    }
    table {
        margin-left: 1em;
    }
  </style>
`

export function editDeviceDialogMarkup(device: any, locationsLevels: string[]): string {
  const syncLocations = []
  for (let i = 0; i < MAX_SYNC_LOCATIONS; i++) {
    syncLocations.push(device.syncLocations[i] ? device.syncLocations[i] : null)
  }
  return `
      <paper-dialog-scrollable>
        <h2>${escapeHtml(_TRANSLATE('Device Settings'))}</h2>
        <tangy-form>
          <tangy-form-item id="edit-device"
            on-open="
              ${template__calculateDownSyncSizeFunction()}
            "
            on-change="${onChangeScript(locationsLevels, syncLocations)}"
          >
            ${dialogStyle}
            <table>
              <tr><td class="device-settings-list">${escapeHtml(_TRANSLATE('ID'))}</td><td>${escapeHtml(device._id)}</td></tr>
              <tr><td class="device-settings-list">${escapeHtml(_TRANSLATE('Token'))}</td><td>${escapeHtml(device.token)}</td></tr>
              <tr><td class="device-settings-list">${escapeHtml(_TRANSLATE('Claimed'))}</td><td>${escapeHtml(device.claimed ? _TRANSLATE('Yes') : _TRANSLATE('No'))}</td></tr>
            </table>
            <tangy-input name="description" label="${escapeHtml(_TRANSLATE('Device description'))}" value="${escapeHtml(device.description ? device.description : '')}"></tangy-input>
            <tangy-checkbox
              name="reconfigure_assigned_location"
              label="${escapeHtml(_TRANSLATE('Reconfigure assigned location'))}"
              hint-text="${escapeHtml(_TRANSLATE('Warning: Reconfiguring assigned location will not take affect on the Device until this Device record is Reset and then the app is reinstalled on the Tablet.'))}"
            >
            </tangy-checkbox>
            <tangy-location
              name="assigned_location"
              label="${escapeHtml(_TRANSLATE('Assign device to location at which location?'))}"
              hint-text="${escapeHtml(_TRANSLATE('This determines the default location metadata for syncing that is applied to a new Case. Your forms may reassign a Case, see change-location-of-case form in the case-module content set for an example.'))}"
              disable-if="!getValue('reconfigure_assigned_location')"
              show-levels='${escapeHtml(locationsLevels.join(','))}'
              ${device.assignedLocation && device.assignedLocation.value ? `
                value='${escapeHtml(JSON.stringify(device.assignedLocation.value))}'
              ` : ''}
            >
            </tangy-location>
            <tangy-checkbox
              name="reconfigure_sync"
              label="${escapeHtml(_TRANSLATE('Reconfigure sync'))}"
              hint-text="${escapeHtml(_TRANSLATE('Warning: Reconfiguring sync will result in the device deleting all of its data and downloading everything given the new sync settings.'))}"
            >
            </tangy-checkbox>
            <tangy-select
              name="number_of_sync_locations"
              label="${escapeHtml(_TRANSLATE('Number of locations to sync to'))}"
              disable-if="!getValue('reconfigure_sync')"
              value="${escapeHtml(device.syncLocations.length ? device.syncLocations.length : 0)}"
            >
              ${numberOfSyncLocationOptions(syncLocations)}
            </tangy-select>
            ${syncLocationInputs(locationsLevels, syncLocations, true)}
            ${template__calculateDownSyncSizeButton()}
          </tangy-form-item>
        </tangy-form>
      </paper-dialog-scrollable>
    `
}

export function generateDevicesDialogMarkup(locationsLevels: string[]): string {
  // Blank sync locations for the template to iterate over.
  const syncLocations = new Array(MAX_SYNC_LOCATIONS).fill(null)
  return `
    <paper-dialog-scrollable>
      <tangy-form>
        <tangy-form-item id="edit-device"
        on-open="
          ${template__calculateDownSyncSizeFunction()}
        "
        on-change="${onChangeScript(locationsLevels, syncLocations)}">
          ${dialogStyle}
          <tangy-input name="number_of_devices" value="1" label="${escapeHtml(_TRANSLATE('Number of devices to generate'))}" type="number" required></tangy-input>
          <tangy-input name="description" label="${escapeHtml(_TRANSLATE('Device description'))}"></tangy-input>
          <tangy-location
            name="assigned_location"
            label="${escapeHtml(_TRANSLATE('Assign device to location at which location?'))}"
            hint-text="${escapeHtml(_TRANSLATE('This determines the default location metadata for syncing that is applied to a new Case. Your forms may reassign a Case, see change-location-of-case form in the case-module content set for an example.'))}"
            show-levels='${escapeHtml(locationsLevels.join(','))}'
          >
          </tangy-location>
          <tangy-select
            name="number_of_sync_locations"
            label="${escapeHtml(_TRANSLATE('Number of locations to sync to'))}"
            value="1"
          >
            ${numberOfSyncLocationOptions(syncLocations)}
          </tangy-select>
          ${syncLocationInputs(locationsLevels, syncLocations, false)}
          ${template__calculateDownSyncSizeButton()}
        </tangy-form-item>
      </tangy-form>
    </paper-dialog-scrollable>
    `
}
