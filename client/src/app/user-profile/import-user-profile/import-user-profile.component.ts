import { Component } from '@angular/core';

// Profile import by short code is retired: its server routes read a teacher's whole history on the
// site-wide upload token and were removed. Upload + own records sync (improved sync) replaces it. The
// page makes no request and deletes nothing; it only says what to do instead.
@Component({
  standalone: false,
  selector: 'app-import-user-profile',
  templateUrl: './import-user-profile.component.html',
  styleUrls: ['./import-user-profile.component.css']
})
export class ImportUserProfileComponent {
}
