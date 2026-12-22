export class UserAccount {
  // `_id` is the immutable storage id (names the records DB, keys the lockbox).
  // `username` and `email` are mutable login aliases resolved to it, so renaming moves no database.
  _id:string
  username:string
  email:string
  password:string
  securityQuestionResponse:string
  userUUID:string
  initialProfileComplete:boolean
  constructor(data:any) {
    Object.assign(this, data)
    // Prefer a stored `username` alias; fall back to `_id` for legacy docs that predate the alias
    // (they were created with username === _id, so this is behavior-identical for them).
    this.username = data?.username ?? data?._id
  }
} 