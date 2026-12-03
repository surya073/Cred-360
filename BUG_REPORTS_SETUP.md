# Bug reports: one-time setup (Development)

The routes live in `functions/cred_360_function/bugReports.js`. They need one Data Store table.
The File Store folder `bug_report_screenshots` is found, or created, automatically on the first upload.

## Data Store table `BugReports`

Scope **Organization**, like the other tables. All columns are **Var Char** unless noted.

| Column               | Type           | Notes                                                    |
|----------------------|----------------|----------------------------------------------------------|
| `bug_reference`      | Var Char (40)  | `BUG-YYYYMMDD-XXXX`                                      |
| `title`              | Var Char (200) |                                                          |
| `description`        | **Text**       | up to 5000 chars                                         |
| `category`           | Var Char (30)  | ui, functional, performance, login, security, chat, notification, other |
| `severity`           | Var Char (20)  | low, medium, high, critical                              |
| `status`             | Var Char (20)  | open, in_progress, resolved, closed, wont_fix            |
| `reported_by`        | Var Char (50)  | Catalyst user_id                                         |
| `reporter_email`     | Var Char (255) |                                                          |
| `page_url`           | **Text**       |                                                          |
| `browser_info`       | **Text**       |                                                          |
| `screenshot_file_id` | Var Char (50)  | File Store id, empty when no screenshot                  |
| `assigned_to`        | Var Char (50)  | user_id of the admin handling it                         |
| `resolution_notes`   | **Text**       |                                                          |
| `created_time`       | Var Char (30)  | `YYYY-MM-DD HH:mm:ss` UTC (same convention as the other tables) |
| `updated_time`       | Var Char (30)  |                                                          |

The function reads and writes this table with the app's admin scope, after its own checks:
a reporter sees only their own rows, and only Admins can list everything or change status.
No table permission is needed for ordinary roles.

## Security notes
- Screenshots are accepted only when the file **bytes** are PNG, JPEG or WebP (the file name and
  browser-supplied type are ignored). Maximum 5 MB.
- Screenshots are never public. They are streamed by `GET /api/bug-reports/:id/screenshot` after
  the same owner/admin check, with `Content-Security-Policy: sandbox` and `no-store`.
- High and critical reports notify every Admin. Status changes notify the reporter.
