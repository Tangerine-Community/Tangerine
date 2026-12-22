# Data structures

Tangerine stores each record as a JSON document in the group's database. This page lists the collections the server understands and how the reporting modules treat them.

CSV output through the changes feed supports one collection: `TangyFormResponse`. A document that should appear in a CSV must have `collection: "TangyFormResponse"`.

## TangyFormResponse

A `TangyFormResponse` holds everything a user entered into one tangy form. It is saved when the user submits or saves the form. Values are stored in `items[].inputs[]`. See [Facades for custom apps](facades.md#reading-a-response) for a helper that flattens a response.

Reporting modules such as `csv` and `mysql-js` can adapt the output through hooks. See [Building a module](modules.md#hooks). By default the output is a header row of input names and one row per `TangyFormResponse`.

## Registers

A register is a snapshot of a list of things being tracked, such as the students in a class on one day. A `TangyFormResponse` collects data about one unit or participant. A register collects data about many.

Teach registers have a `type` of `attendance`, `behavior` or `scores`. They carry a list of per-student rows: `attendanceList`, `studentBehaviorList` or `scoreList`. The `csv` module flattens these types. For `attendance`, the CSV generator (`server/src/scripts/generate-csv/batch.js`) writes one row for each student in `attendanceList`.

For the field-level layout of registers and other Teach documents, see [Teach data dictionary](teach-data-dictionary.md) and [Teach record IDs](teach-record-ids.md).

## Cases

Legacy, to be upgraded. A case definition manages participants and the forms submitted about each of them. See the [case data model](../editor/case-module/case-data-model.md). Teach has no case definition. It keeps the class, student and assessment relationships in app logic.
