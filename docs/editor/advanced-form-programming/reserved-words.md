# Reserved words in Tangerine

The following words should not be used as field names in Tangerine because they will cause clashes with mysql export and other features:
- buildChannel
- buildId
- collection
- complete
- dbRevision
- deviceId
- estimate
- eventformid
- formID_sanitized
- groupId
- inactive
- required
- startDate
- startUnixtime
- type
- uploadDatetime

!!! warning "Legacy"
    The case module is legacy, temporarily not maintained, to be upgraded soon. If your group uses it, also avoid these case words as field names: `caseDefinitionId`, `caseId`, `caseRoleId`, `caseEventId`, `participantId`.

## Roster field names

A tablet cannot add or change these fields on any record, so do not use them as field names in a form either: `sisId`, `rosterTeacher`, `rosterStudentCore`, `rosterClass`, `rosterServiceAccount`, `annexOf`, `syncTrustState`, `registrationToken`, `registrationTokenActive`, `registrationTokenReusable`, `registrationTokenRevoked`. The server's roster guard refuses the write.
