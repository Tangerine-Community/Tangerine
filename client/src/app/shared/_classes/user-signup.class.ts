export class UserSignup {
  adminPassword:string = ''
  username:string = ''
  // Optional login alias (foundation for OAuth). Blank is valid — offline / no-email registration
  // must keep working. Stored as an alias on the account, never used to name any database.
  email:string = ''
  password:string = ''
  confirmPassword:string = ''
  securityQuestionResponse:string = ''
  constructor(data) {
    Object.assign(this, data)
  }
}