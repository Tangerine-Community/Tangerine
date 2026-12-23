import { FormInfo } from 'src/app/tangy-forms/classes/form-info.class';
import { unlistedFormIds } from 'src/app/tangy-forms/form-listing';
import { recordSyncState } from './record-sync-state';
import { isMainLocationList, locationListName, recordLocation, RecordLocation } from '../form-records/record-location';


import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { UserService } from '../../shared/_services/user.service';
import { AppConfigService } from '../../shared/_services/app-config.service';

function _window(): any {
  return window;
}

@Injectable()
export class CaseManagementService {

  monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  constructor(
    private userService: UserService,
    private http: HttpClient,
    private appConfigService: AppConfigService
  ) {
  }
  async getMyLocationVisits(month: number, year: number) {
    const res = await this.appConfigService.getLocationList();
    const allLocations:any = Object.assign({}, res);
    // Calculate our locations by generating the path in the locationList object.
    const locationList = allLocations.locations;
    const locations = [];
    const results = await this.getVisitsByYearMonthLocationId();
    const visits = removeDuplicates(results, 'key'); // Remove duplicates due to multiple form responses in a given location in a day
    visits.forEach(visit => {
      const parts = this._splitQueryKeyParts(visit.key)
      if (parts.month === month.toString() && parts.year === year.toString()) {
        let item = findById(locationList, parts.location);
        if (!item) {
          locations.push({
            location: parts.location,
            visits: countUnique(visits, parts.location),
            id: parts.location
          })
        } else {
          locations.push({
            location: item.label,
            visits: countUnique(visits, item['id'].toString()),
            id: item['id']
          });
        }
      }

    });
    return removeDuplicates(locations, 'id');
  }

  async getFilterDatesForAllFormResponses() {
    const results = await this.getVisitsByYearMonthLocationId();
    const timeLapseFilter = [];
    const visits = removeDuplicates(results, 'key'); // Remove duplicates due to multiple form responses in a given location in a day
    visits.forEach(visit => {
      const parts = this._splitQueryKeyParts(visit.key)
      timeLapseFilter.push({
        value: `${parts.month}-${parts.year}`,
        label: `${this.monthNames[parts.month]}, ${parts.year}`,
      });
    });
    return removeDuplicates(timeLapseFilter, 'value');
  }

  _splitQueryKeyParts(key) {
      // This is a very hacky way to get the dates from the result key
      // A better fix would be to assign the values to the result value
      let keyParts = key.split('-')
      const yearKey = keyParts.pop()
      const monthKey = keyParts.pop()
      const dayKey = keyParts.pop()
      const locationKey = keyParts.join('-')

      return { year: yearKey, month: monthKey, day: dayKey, location: locationKey }
  }

  async  getFilterDatesForAllFormResponsesByLocationId(locationId: string) {
    const userDb = await this.userService.getUserDatabase()
    const result = await userDb.query('tangy-form/responsesByLocationId', { key: locationId, include_docs: true });
    const timeLapseFilter = [];
    result.rows.forEach(observation => {
      const date = new Date(observation.doc.startUnixtime);
      timeLapseFilter.push({
        value: `${date.getMonth()}-${date.getFullYear()}`,
        label: `${this.monthNames[date.getMonth()]}-${date.getFullYear()}`
      });
    });
    return removeDuplicates(timeLapseFilter, 'value');
  }

  async getFormList() {
    return <Array<FormInfo>>await this.http.get('./assets/forms.json')
      .toPromise()
  }

  // Records for the dedicated submitted/pending screen: completed + in-progress responses
  // with their lowest-level location resolved to a label. Returns one flat list; the
  // component handles range filtering, status segmenting and optional grouping by location.
  async getFormRecords() {
    const userDb = await this.userService.getUserDatabase();
    const formList = await this.getFormList();
    const titleById = {};
    formList.forEach(form => titleById[form.id] = form.title);
    const unlisted = unlistedFormIds(formList);

    const completedRows = (await userDb.query('tangy-form/responsesCompleted', { include_docs: true })).rows;
    const pendingRows = (await userDb.query('tangy-form/responsesUnLockedAndNotUploaded', { include_docs: true })).rows;
    const resolveLocation = await this.locationResolver([...completedRows, ...pendingRows].map(row => row.doc).filter(doc => doc));

    const records = [];
    completedRows
      .map(row => row.doc)
      .filter(doc => doc && doc.complete === true && doc.form && doc.form.id !== 'user-profile' && !unlisted.has(doc.form.id))
      .forEach(doc => {
        const modifiedOn = doc.tangerineModifiedOn || doc.lastModified || doc.startUnixtime || 0;
        const sync = recordSyncState(doc);
        const location = resolveLocation(doc);
        records.push({
          _id: doc._id,
          title: titleById[doc.form.id] || (doc.form && doc.form.title) || doc.form.id,
          status: sync.status,
          pending: false,
          date: modifiedOn || doc.uploadDatetime || 0,
          syncedOn: sync.syncedOn,
          locationKey: location.key,
          locationLabel: location.label,
          parentLabel: location.parentLabel,
          progress: 100
        });
      });
    pendingRows
      .map(row => row.doc)
      .filter(doc => doc && doc.complete === false && doc.form && doc.form.id !== 'user-profile' && !unlisted.has(doc.form.id))
      .forEach(doc => {
        const sync = recordSyncState(doc);
        const location = resolveLocation(doc);
        records.push({
          _id: doc._id,
          title: titleById[doc.form.id] || (doc.form && doc.form.title) || doc.form.id,
          status: sync.status,
          pending: true,
          date: doc.tangerineModifiedOn || doc.lastModified || doc.startUnixtime || 0,
          syncedOn: sync.syncedOn,
          locationKey: location.key,
          locationLabel: location.label,
          parentLabel: location.parentLabel,
          progress: this.computeProgress(doc)
        });
      });
    return records.sort((a, b) => (b.date || 0) - (a.date || 0));
  }

  /**
   * Loads each location list the responses are linked to, once.
   * @returns a function that gives the place a response is about
   */
  private async locationResolver(docs: any[]): Promise<(doc: any) => RecordLocation> {
    const lists = {};
    await Promise.all(Array.from(new Set(docs.map(locationListName))).map(async name => {
      const list = await (isMainLocationList(name)
        ? this.appConfigService.getLocationList()
        : this.http.get(`./assets/locations/${encodeURIComponent(name)}`).toPromise()).catch(() => null);
      let labelById;
      lists[name] = { list, labelById: () => labelById = labelById || buildLocationLabelMap(list && list.locations, {}) };
    }));
    return doc => {
      const { list, labelById } = lists[locationListName(doc)];
      return recordLocation(doc, list, labelById);
    };
  }

  /**
   * How far an unfinished response is: the share of sections in use before the open one, or of answered
   * questions when there is one section. Only a finished response is 100%.
   */
  computeProgress(doc): number {
    const sections = (doc.items || []).filter(item => item && !item.disabled);
    if (sections.length > 1) {
      const index = Math.max(0, sections.findIndex(item => item.open));
      return Math.round((index / sections.length) * 100);
    }
    // Fallback: share of visible inputs that have a value.
    let totalInputs = 0;
    let filled = 0;
    (doc.items || []).forEach(item => {
      (item.inputs || []).forEach(input => {
        if (!input || input.hidden) { return; }
        totalInputs++;
        const value = input.value;
        const hasValue = Array.isArray(value)
          ? value.length > 0
          : (value !== undefined && value !== null && value !== '');
        if (hasValue) { filled++; }
      });
    });
    return totalInputs > 0 ? Math.min(99, Math.round((filled / totalInputs) * 100)) : 0;
  }
  async getVisitsByYearMonthLocationId(locationId?: string, include_docs?: boolean) {
    const options = { key: locationId, include_docs };
    const userDb = await this.userService.getUserDatabase()
    const result = await userDb.query('tangy-form/responsesByYearMonthLocationId', options);
    return result.rows;
  }

  async getResponsesByLocationId(locationId: string, period?: string) {
    const userDb = await this.userService.getUserDatabase()
    const result = await userDb.query('tangy-form/responsesByLocationId', { key: locationId, include_docs: true });
    const currentDate: Date = new Date();
    const monthYear = period ? period : `${currentDate.getMonth()}-${currentDate.getFullYear()}`;
    const monthYearParts = monthYear.split('-');
    result.rows = result.rows.filter(observation => {
      const formStartDate = new Date(observation.doc.startUnixtime);
      return formStartDate.getMonth().toString() === monthYearParts[0] && formStartDate.getFullYear().toString() === monthYearParts[1];
    });
    const data = await this.transformResultSet(result.rows);
    return data;
  }
  async transformResultSet(result) {
    const appConfig = await this.appConfigService.getAppConfig();
    const columnsToShow = appConfig.columnsOnVisitsTab;
    const formList = await this.getFormList();
    const unlisted = unlistedFormIds(formList);

    const observations = result.filter(observation => !unlisted.has(observation.doc.form['id'])).map(async (observation) => {
      let columns = await this.getDataForColumns(observation.doc['items'], columnsToShow);
      columns = columns.filter(x => x !== undefined);
      const index = formList.findIndex(c => c.id === observation.doc.form['id']);
      let formTitle = ''
      if (index !== -1) {
        formTitle = formList[index]['title']
      } else if (observation.doc.form.title) {
        formTitle = observation.doc.form.title
      } else {
        formTitle = observation.doc.form.id
      }
      return {
        formTitle,
        startDatetime: observation.doc.startUnixtime,
        uploadDatetime: observation.doc.uploadDatetime,
        complete: observation.doc.complete,
        formIndex: index,
        _id: observation.doc._id,
        columns
      };
    });
    return Promise.all(observations);
  }

  async getDataForColumns(array, columns) {
    return columns.map(column => {
      const data = array.map(el => {
        return el.inputs.find(e => e.name === column);
      }).find(x => x);
      return ({
        name: data ? data.name : column,
        value: data ? data.value : ''
      });

    });
  }
}
function removeDuplicates(array, property) {
  return array.filter((obj, pos, arr) => {
    return arr.map(mappedObject => mappedObject[property]).indexOf(obj[property]) === pos;
  });
}
function countUnique(array, key) {
  let count = 0;
  array.forEach((item) => {
    count += item.key.toString().startsWith(key) ? 1 : 0;
  });
  return count;
}

// Walk the nested location tree once, collecting every node that has an id into a
// flat { id: label } map for O(1) lookups.
function buildLocationLabelMap(node, map) {
  if (!node || typeof node !== 'object') {
    return map;
  }
  if (node.id !== undefined && node.id !== null) {
    map[node.id] = (node.label !== undefined && node.label !== null) ? node.label : node.id;
  }
  for (const p in node) {
    if (node.hasOwnProperty(p) && typeof node[p] === 'object') {
      buildLocationLabelMap(node[p], map);
    }
  }
  return map;
}

function findById(object, property) {
  // Early return
  if (object.id === property) {
    return object;
  }
  let result;
  for (const p in object) {
    if (object.hasOwnProperty(p) && typeof object[p] === 'object') {
      result = findById(object[p], property);
      if (result) {
        return result;
      }
    }
  }
  return result;
}
